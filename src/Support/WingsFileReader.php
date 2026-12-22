<?php

namespace AddonBrowser\Support;

use Illuminate\Http\Client\RequestException;
use Illuminate\Http\Client\Response;
use Pterodactyl\Exceptions\Http\Connection\DaemonConnectionException;
use Pterodactyl\Models\Server;
use Pterodactyl\Services\Daemon\DaemonConnection;

/**
 * **Bounded, streamed** reads from Wings: a server file for the hash-based
 * verification (read()), and the raw requests behind it (streamGet()), also
 * used by the admin screen for its bounded folder listings. Read-only: only
 * GET endpoints are called, nothing is ever written to the server.
 *
 * The panel's file contracts don't fit: `ReadsFileContents` loads the whole
 * body in memory and only checks the size afterwards, and `ListsDirectories`
 * uses the panel's timeouts. Here the panel's internal Wings client
 * (`Pterodactyl\Services\Daemon\DaemonConnection`, **not documented for
 * extensions**; this class is the only place the extension uses it) is asked
 * for a streamed response (`stream => true`), the body is read in CHUNK-byte
 * chunks while counting, and the connection is **cut** as soon as the ceiling
 * (MAX_BYTES) or the listed size is exceeded: the file may have been replaced
 * by a huge one between the listing and the read. Each chunk is passed to a
 * callback (SHA1, fingerprint): memory stays bounded by the caller.
 *
 * **No fallback**: if that internal API is missing or changed (class or method
 * absent, unexpected type), nothing is read (READ_UNSUPPORTED) and the caller
 * abandons the hash verification of the file. We never fall back to a
 * whole-file read: the queue worker is shared with the panel and must not be
 * made to load an unbounded file.
 *
 * Actually cutting the connection requires Guzzle's StreamHandler, so
 * `allow_url_fopen` enabled (otherwise cURL loads the whole body before
 * handing it over): without it, nothing is read (READ_UNSUPPORTED). Bounded
 * durations: connection (CONNECT_SECONDS), waiting for the response and total
 * duration (`$maxSeconds`, checked between two chunks), a stalled read
 * (READ_STALL_SECONDS): a read lasts at most CONNECT_SECONDS + `$maxSeconds` +
 * READ_STALL_SECONDS.
 *
 * Result (READ_* constants): only READ_OK means "file read in full, exactly
 * the listed size"; in every other case, the caller must not compute or cache
 * anything.
 *
 * **Path**: built only by path() from the game's target folder
 * (gameConfig.json) and a name from the listing, checked (no `/`, no `\`,
 * neither `.` nor `..`, no null or control byte, a detection extension
 * optionally followed by `.disabled`). Never a path from the client.
 */
class WingsFileReader
{
    /** Ceiling for a file read (50 MB). */
    public const MAX_BYTES = 50 * 1024 * 1024;

    /** Size of a read chunk. */
    public const CHUNK = 65536;

    public const READ_OK = 'ok';

    /** Ceiling exceeded (per the listing, or during the read): connection cut. */
    public const READ_TOO_LARGE = 'too_large';

    /** Bytes received ≠ listed size (file replaced, truncated, still being uploaded). */
    public const READ_SIZE_MISMATCH = 'size_mismatch';

    /** Maximum read duration exceeded: connection cut. */
    public const READ_TIMEOUT = 'timeout';

    /** Wings answered with an error (file gone…): only this file is given up. */
    public const READ_FAILED = 'failed';

    /** Node unreachable (no response): the caller stops the whole batch. */
    public const READ_UNREACHABLE = 'unreachable';

    /** Name refused: nothing is asked of Wings. */
    public const READ_REFUSED = 'refused';

    /** Streaming impossible on this PHP (allow_url_fopen disabled): nothing is read. */
    public const READ_UNSUPPORTED = 'unsupported';

    /** Connection timeout to the node, in seconds. */
    public const CONNECT_SECONDS = 5;

    /** Longest wait for one chunk (stalled read), in seconds. */
    public const READ_STALL_SECONDS = 5;

    /**
     * Can Wings be asked for a response that is read as it arrives and cut at
     * will? Two conditions, checked on every call since a panel or PHP update
     * can change them:
     * - the panel's internal Wings client still has the shape used here;
     * - `allow_url_fopen` is enabled: with `stream => true`, Guzzle only uses
     *   its StreamHandler (read as data arrives, can be cut) when it is;
     *   otherwise the request goes through cURL, which loads the **whole**
     *   body before handing it over, and no ceiling would protect anything.
     */
    public static function streamingSupported(): bool
    {
        return filter_var(ini_get('allow_url_fopen'), FILTER_VALIDATE_BOOLEAN)
            && class_exists(DaemonConnection::class)
            && method_exists(DaemonConnection::class, 'forNode')
            && method_exists(DaemonConnection::class, 'request');
    }

    /**
     * Streamed GET on a Wings server endpoint (`$endpoint` after
     * `/api/servers/<uuid>/`). The extension's only call to the panel's
     * internal Wings client. Duration bounds: connection, waiting for the
     * response, and each chunk read; the caller checks its overall deadline
     * between two chunks and closes the body to cut the connection.
     *
     * @param array<string, string> $query
     *
     * @throws DaemonConnectionException Wings error response, or no response
     * @throws \Error the internal client no longer has the expected shape
     */
    public static function streamGet(Server $server, string $endpoint, array $query, float $connectSeconds, float $timeoutSeconds, float $stallSeconds): Response
    {
        return DaemonConnection::forNode($server->node)->request(
            'GET',
            sprintf('/api/servers/%s/%s', $server->uuid, ltrim($endpoint, '/')),
            [
                'query' => $query,
                'stream' => true,
                'connect_timeout' => $connectSeconds,
                'timeout' => $timeoutSeconds,
                'read_timeout' => $stallSeconds,
            ]
        );
    }

    /**
     * Streamed response of Wings for `$path`. Overridable for tests.
     *
     * @throws DaemonConnectionException
     */
    protected function open(Server $server, string $path, float $maxSeconds): \Psr\Http\Message\StreamInterface
    {
        $response = self::streamGet($server, 'files/contents', ['file' => $path], self::CONNECT_SECONDS, max(1.0, $maxSeconds), self::READ_STALL_SECONDS);

        return $response->toPsrResponse()->getBody();
    }

    /**
     * Path of a file in the target folder, or null if the name is refused.
     * `$folder` comes from gameConfig.json (`target_folder`), `$name` from
     * Wings' listing; `$extensions` = `installed_detection.extensions`.
     *
     * @param string[] $extensions lowercase
     */
    public static function path(string $folder, string $name, array $extensions): ?string
    {
        $folder = trim($folder, '/');
        if ($folder === '' || str_contains($folder, '..') || str_contains($folder, '\\') || preg_match('/[\x00-\x1f\x7f]/', $folder) === 1) {
            return null;
        }
        if ($name === '' || $name === '.' || $name === '..' || strlen($name) > 255
            || str_contains($name, '/') || str_contains($name, '\\')
            || preg_match('/[\x00-\x1f\x7f]/', $name) === 1 || ! mb_check_encoding($name, 'UTF-8')) {
            return null;
        }

        $base = preg_replace('/\.disabled$/i', '', $name);
        $extension = strtolower(pathinfo((string) $base, PATHINFO_EXTENSION));
        if ($extension === '' || ! in_array($extension, $extensions, true) || $base === '.' . $extension) {
            return null;
        }

        return '/' . $folder . '/' . $name;
    }

    /**
     * Reads `$path` on the server as a stream, passing each chunk to
     * `$onChunk`. `$expectedSize` = listed size. Cuts the connection as soon as
     * MAX_BYTES or `$expectedSize` is exceeded, or after `$maxSeconds`. Never
     * throws (an exception from the callback gives READ_FAILED).
     *
     * @param callable(string): void $onChunk
     * @return string a READ_* constant
     */
    public function read(Server $server, string $path, int $expectedSize, callable $onChunk, float $maxSeconds = 30.0): string
    {
        if ($expectedSize < 0 || $expectedSize > self::MAX_BYTES) {
            return self::READ_TOO_LARGE;
        }
        if ($path === '' || $path[0] !== '/' || preg_match('#(^|/)\.\.?(/|$)#', $path) === 1 || str_contains($path, '\\')) {
            return self::READ_REFUSED;
        }

        if (! static::streamingSupported()) {
            return self::READ_UNSUPPORTED;
        }

        $deadline = microtime(true) + $maxSeconds;
        $body = null;
        try {
            try {
                $body = $this->open($server, $path, $maxSeconds);
            } catch (\Error $ex) {
                // The panel's internal client no longer has the shape we use
                // (missing method, changed signature, unexpected type): no
                // fallback, the file is not verified.
                return self::READ_UNSUPPORTED;
            }

            $received = 0;
            while (! $body->eof()) {
                $chunk = $body->read(self::CHUNK);
                if ($chunk === '') {
                    // Read with no data: actual end or waiting; eof() decides.
                    if (microtime(true) > $deadline) {
                        return self::READ_TIMEOUT;
                    }
                    continue;
                }
                $received += strlen($chunk);
                if ($received > self::MAX_BYTES) {
                    return self::READ_TOO_LARGE;
                }
                if ($received > $expectedSize) {
                    return self::READ_SIZE_MISMATCH;
                }
                if (microtime(true) > $deadline) {
                    return self::READ_TIMEOUT;
                }
                $onChunk($chunk);
            }

            return $received === $expectedSize ? self::READ_OK : self::READ_SIZE_MISMATCH;
        } catch (DaemonConnectionException $ex) {
            // Error response from Wings (file gone, unreadable…): this file
            // only. No response: node unreachable, the batch stops.
            return $ex->getPrevious() instanceof RequestException ? self::READ_FAILED : self::READ_UNREACHABLE;
        } catch (\Throwable $ex) {
            // Stream interrupted mid-read (timeout, cut), or an error from the
            // callback: nothing is computed.
            return self::READ_FAILED;
        } finally {
            // Cut the connection (without reading the rest of the body).
            try {
                $body?->close();
            } catch (\Throwable $ex) {
                // Nothing more to do.
            }
        }
    }
}
