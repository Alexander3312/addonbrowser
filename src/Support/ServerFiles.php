<?php

namespace AddonBrowser\Support;

use Illuminate\Http\Client\RequestException;
use Pterodactyl\Contracts\Files\ListsDirectories;
use Pterodactyl\Contracts\Files\WritesFileContents;
use Pterodactyl\Exceptions\Http\Connection\DaemonConnectionException;
use Pterodactyl\Models\Server;
use Symfony\Component\HttpFoundation\Response;

/**
 * The extension's only access to a server's files: it goes through the panel's
 * file contracts (Wings), never the daemon repository directly.
 */
class ServerFiles
{
    public function __construct(
        private ListsDirectories $lister,
        private WritesFileContents $writer
    ) {
    }

    /**
     * Names of the entries of a directory. Throws on a daemon error: callers
     * that can degrade (environment detection) catch it themselves.
     *
     * @return string[]
     */
    public function listNames(Server $server, string $directory = '/'): array
    {
        return collect($this->lister->list($server, $directory))
            ->pluck('name')
            ->filter(fn ($name) => is_string($name) && $name !== '')
            ->values()
            ->all();
    }

    /**
     * Raw entries of a directory as the panel returns them (`name`, `size`,
     * `modified`, `file`, `directory`, `symlink`…). Same errors as listNames().
     *
     * @return array<int, mixed>
     */
    public function listEntries(Server $server, string $directory = '/'): array
    {
        return $this->lister->list($server, $directory);
    }

    /**
     * Whether $name exists in $directory. A missing directory means the file
     * is missing too (see directoryIsMissing()); any other listing error is
     * thrown, so a caller never mistakes "unknown" for "absent".
     *
     * @throws DaemonConnectionException
     */
    public function exists(Server $server, string $directory, string $name): bool
    {
        try {
            return in_array($name, $this->listNames($server, $directory), true);
        } catch (DaemonConnectionException $ex) {
            if ($ex->getStatusCode() === Response::HTTP_NOT_FOUND || $this->directoryIsMissing($server, $directory, $ex)) {
                return false;
            }

            throw $ex;
        }
    }

    /**
     * Listing $directory failed with $ex: is the directory really missing?
     * Wings answers 500 (not 404) for a directory that doesn't exist, as for
     * other errors, so it's only considered missing if the parent's listing
     * **proves** it (no entry with that name, or a regular file with that
     * name). Node unreachable (no answer from Wings), unreadable parent, or an
     * entry present as a directory or link: not proven, false. No second call
     * when the node didn't answer: it would fail the same way, after the same
     * delay.
     */
    public function directoryIsMissing(Server $server, string $directory, DaemonConnectionException $ex): bool
    {
        $previous = $ex->getPrevious();
        if (! $previous instanceof RequestException || ! isset($previous->response)) {
            return false;
        }

        $path = '/' . trim($directory, '/');
        if ($path === '/') {
            return false;
        }

        try {
            $siblings = $this->listEntries($server, dirname($path));
        } catch (\Throwable) {
            // Unreadable parent, or a listing that isn't the expected JSON: not a proof.
            return false;
        }

        $name = basename($path);
        foreach ($siblings as $entry) {
            if (is_array($entry) && ($entry['name'] ?? null) === $name) {
                return ($entry['file'] ?? null) === true && empty($entry['directory']) && empty($entry['symlink']);
            }
        }

        return true;
    }

    /**
     * Writes (creates or replaces) a file. The caller has already checked the
     * permission that matches creating or replacing.
     *
     * @throws DaemonConnectionException
     */
    public function write(Server $server, string $path, string $contents): void
    {
        $this->writer->write($server, $path, $contents);
    }
}
