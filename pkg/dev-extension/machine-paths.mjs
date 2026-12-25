// A path on a Windows machine, in the two ways it is written. Workbench keeps every folder of a machine as POSIX has it,
// so `C:\Users\dev\site` is kept as `/c/Users/dev/site`, which is also how Git Bash there names it; the person, and
// everything PowerShell is given, has the Windows one. Used by the page, dev-api and agents-api (gen-seed.mjs, SHARED).

/** Whether `text` is typed as Windows has a path: `C:\...`, `C:/...`, `C:`, `~\...` or `\`. */
export function isWindowsPath(text) {
  return /^(?:[A-Za-z]:(?:[\\/]|$)|~\\|\\$)/.test(String(text || ''));
}

/** A path as it is kept: a Windows one as `/c/Users/dev`, and any other as it is. */
export function machinePathKept(text) {
  const said = String(text || '');

  if (!isWindowsPath(said)) {
    return said;
  }
  const slashed = said.replace(/\\/g, '/');

  return (/^[A-Za-z]:/.test(slashed) ? `/${ slashed[0].toLowerCase() }${ slashed.slice(2) }` : slashed).replace(/(.)\/+$/, '$1');
}

/** A kept path as Windows has it: `/c/Users/dev` is `C:\Users\dev`, `/c` is `C:\`, `~/site` is `~\site`, and `/`, above the drives, is `\`. */
export function windowsPath(kept) {
  const text = String(kept || '');
  const drive = /^\/([A-Za-z])(?:\/(.*))?$/.exec(text);

  return drive ? `${ drive[1].toUpperCase() }:\\${ (drive[2] || '').replace(/\//g, '\\') }` : text.replace(/\//g, '\\');
}
