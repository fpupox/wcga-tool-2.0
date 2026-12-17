import { spawn } from 'node:child_process';

const WINDOWS_SCRIPT = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Choose the project folder to audit'
$dialog.ShowNewFolderButton = $true
$result = $dialog.ShowDialog()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dialog.SelectedPath
}
`.trim();

const MAC_SCRIPT = 'POSIX path of (choose folder with prompt "Choose the project folder to audit")';

/**
 * Open the operating system's native folder picker for the local server user.
 * Returns null when the picker is cancelled.
 */
export async function pickFolder() {
  if (process.platform === 'win32') {
    return runPicker('powershell.exe', ['-NoProfile', '-STA', '-Command', WINDOWS_SCRIPT], {
      windowsHide: true,
      cancelCodes: new Set([1]),
    });
  }

  if (process.platform === 'darwin') {
    return runPicker('osascript', ['-e', MAC_SCRIPT], {
      cancelCodes: new Set([1]),
      cancelText: /user canceled/i,
    });
  }

  if (process.platform === 'linux') {
    try {
      return await runPicker('zenity', ['--file-selection', '--directory', '--title=Choose the project folder to audit'], {
        cancelCodes: new Set([1]),
      });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return runPicker('kdialog', ['--getexistingdirectory', process.cwd(), '--title', 'Choose the project folder to audit'], {
        cancelCodes: new Set([1]),
      });
    }
  }

  const error = new Error(`A native folder picker is not available on ${process.platform}.`);
  error.statusCode = 501;
  throw error;
}

function runPicker(command, args, { windowsHide = false, cancelCodes = new Set(), cancelText = null } = {}) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(command, args, { windowsHide, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(pickerError(error, command));
      return;
    }

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => reject(pickerError(error, command)));
    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout.replace(/^\uFEFF/, '').trim() || null);
        return;
      }
      if (cancelCodes.has(code) && (!stderr.trim() || cancelText?.test(stderr))) {
        resolve(null);
        return;
      }
      reject(pickerError(new Error(stderr.trim() || `${command} exited with code ${code}`), command));
    });
  });
}

function pickerError(error, command) {
  if (error.code === 'ENOENT') {
    const missing = new Error(`The native folder picker (${command}) is not installed.`);
    missing.statusCode = 501;
    missing.code = 'ENOENT';
    return missing;
  }
  const wrapped = new Error(error.message || 'The folder picker could not be opened.');
  wrapped.statusCode = 500;
  return wrapped;
}
