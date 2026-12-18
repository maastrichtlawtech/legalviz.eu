# Publishing legalviz

The CLI package is public and unscoped. Both `legalviz` and `eurlex` point to
the same executable. Use Node.js 24 and npm 11.5.1 or later.

## First release

The first merge adds the manifest and skips automatic publication. After the
merge, use the npm account that should own the package. Verify your email,
enable two-factor authentication and run these commands from the repository
root on the merged commit.

```sh
npm login
npm whoami
npm ci
bash cli/smoke.sh "$PWD/cli"
npm publish ./cli/legalviz-1.0.0.tgz --access public
```

Publish the tested tarball. The source directory alone lacks the shared modules
that the packer collects. Check `npm view legalviz version` after publication.

## Enable automatic releases

Set this up when the next version is ready. npm requires the first successful
trusted publish within two days of configuration. If it expires, delete the
configuration and create it again.

In [npm package settings](https://www.npmjs.com/package/legalviz/access),
choose **Trusted publishing → GitHub Actions**.

| Field | Value |
| --- | --- |
| Organisation or user | `maastrichtlawtech` |
| Repository | `legalviz.eu` |
| Workflow filename | `publish-cli.yml` |
| Environment | Leave blank |
| Allowed actions | Enable direct `npm publish`. Leave dist-tag management off. |

No npm token or GitHub secret is needed. Under **Publishing access**, choose
**Require two-factor authentication and disallow tokens**.

## Subsequent releases

Increase `version` in `cli/package.json` to a new stable version such as
`1.0.1` and merge into `main`. The workflow tests a fresh installation and
publishes that exact tarball with provenance in a separate job. Unchanged
versions skip publication. If the publish step fails, check the package on npm
before rerunning the failed job.

See [npm’s trusted publishing guide](https://docs.npmjs.com/trusted-publishers/).
