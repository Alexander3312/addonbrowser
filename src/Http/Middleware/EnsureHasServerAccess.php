<?php

namespace AddonBrowser\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Level 1 of 2 for routes that target no server: the user has access to at
 * least one server (as owner or subuser) or is a root admin. It stops accounts
 * without a server from using the browsing routes as a relay to Modrinth and
 * CurseForge (with the panel's CurseForge key).
 *
 * It authorizes NOTHING on a specific server: routes that target one keep
 * their own permission check (level 2).
 */
class EnsureHasServerAccess
{
    public function handle(Request $request, Closure $next): Response
    {
        $user = $request->user();
        if (! $user) {
            abort(401);
        }

        if (! $user->root_admin && ! $user->accessibleServers()->exists()) {
            abort(403, "You don't have access to any server.");
        }

        return $next($request);
    }
}
