// Packaging config, computed rather than fixed.
//
// One thing has to change depending on whether a certificate is present, and
// hardcoding either answer breaks the other case:
//
//   - **With a certificate**, `signAndEditExecutable` must be on, or nothing is
//     signed and buying one achieved nothing.
//   - **Without one**, on a Windows machine that refuses symlinks, turning it on
//     makes the build fail outright while extracting the `winCodeSign` cache —
//     so an unsigned build, which is what this ships as today, becomes
//     impossible for a reason that has nothing to do with signing.
//
// So it is decided from the environment. `docs/signing.md` says what to set.
//
// Everything else lives in the `build` block of package.json; this only reaches
// in and adjusts the one field.

// The static half, in its own file rather than in package.json's `build` field.
//
// Not a style choice. electron-builder prefers that field over this file, so
// leaving it there means `electron-builder` run without `--config` silently uses
// the fixed config and the conditional below never happens -- which presents as
// a build that fails on a machine with no certificate, for a reason this file
// exists to prevent. One source, and it is this one.
const base = require("./build-config.json");

/**
 * Whether a Windows code-signing certificate is available to this build.
 *
 * `CSC_LINK` is electron-builder's own variable and holds a path, a URL or a
 * base64 blob — this only asks whether there is one, never what is in it.
 * `WIN_CSC_LINK` is the Windows-specific form and wins where both are set,
 * matching electron-builder's own precedence.
 */
const hasWindowsCertificate =
  (process.env.WIN_CSC_LINK ?? process.env.CSC_LINK ?? "").trim() !== "";

module.exports = {
  ...base,
  win: {
    ...base.win,
    // Off means electron-builder never fetches the signing toolchain, which is
    // what makes an unsigned build work on a machine without symlink privileges.
    // It is not a decision about security: an unsigned build is unsigned either
    // way, and the download page says so.
    signAndEditExecutable: hasWindowsCertificate,
  },
};
