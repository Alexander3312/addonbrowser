<?php

namespace AddonBrowser\Support;

/** Version of the extension (from extension.json), bound by the provider. */
final class ExtensionInfo
{
    public function __construct(public readonly string $version)
    {
    }
}
