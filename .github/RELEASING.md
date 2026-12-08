# npm release

The CI job **Prepare verified npm archive** runs on the default branch only after the complete Node.js/timezone and Chromium/Firefox/WebKit matrices pass. The archive is the exact file installed and type-checked by the isolated consumer smoke test.

1. Open a successful CI run for the intended release revision.
2. Download its `date-picker-npm-<commit SHA>` artifact and extract it.
3. Check `release.json` for the expected version and Git revision; verify the archive using `sha256sum --check SHA256SUMS`.
4. Check that the target version is not already published. Publish that archive with an authenticated npm account with package write access and required two-factor authentication:

   `npm publish ./shelamkoff-date-picker-<version>.tgz --access public --registry https://registry.npmjs.org/`

A version cannot be overwritten. Use a new version for subsequent changes. Use an explicit prerelease tag when publishing a prerelease. CI does not contain npm credentials or automatically publish. Trusted publishing may be configured separately by the npm package owner.

After publication, verify the registry version and integrity before replacing source-built dependency pins in consumers.
