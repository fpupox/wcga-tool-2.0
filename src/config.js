import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const DATA_DIR = path.join(ROOT, 'data');
export const AUDIT_DATA_DIR = path.join(DATA_DIR, 'audits');
export const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const FIXTURES_DIR = path.join(ROOT, 'fixtures');
export const DB_PATH = path.join(DATA_DIR, 'wcga.db');
export const PORT = Number(process.env.WCGA_PORT || 4747);
export const HOST = process.env.WCGA_HOST || '127.0.0.1';
export const APP_VERSION = '2.0.0';

for (const dir of [DATA_DIR, AUDIT_DATA_DIR, PROJECTS_DIR, BACKUP_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

/** Locate a Chromium executable from the Playwright cache, a channel install, or env. */
export function findChromium() {
  if (process.env.WCGA_CHROMIUM && fs.existsSync(process.env.WCGA_CHROMIUM)) {
    return process.env.WCGA_CHROMIUM;
  }

  const candidates = [];
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const pwRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    path.join(local, 'ms-playwright'),
  ].filter(Boolean);
  for (const pwRoot of new Set(pwRoots)) {
    if (!fs.existsSync(pwRoot)) continue;
    for (const entry of fs.readdirSync(pwRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('chromium-')) continue;
      for (const exe of [
        'chrome-win64/chrome.exe', 'chrome-win/chrome.exe',
        'chrome-linux/chrome', 'chrome-linux64/chrome',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      ]) {
        const p = path.join(pwRoot, entry.name, ...exe.split('/'));
        if (fs.existsSync(p)) candidates.push({ p, v: Number(entry.name.split('-')[1]) || 0 });
      }
    }
    // Prefer the headless shell too.
    for (const entry of fs.readdirSync(pwRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('chromium_headless_shell-')) continue;
      for (const exe of [
        'chrome-win/headless_shell.exe', 'chrome-win64/headless_shell.exe',
        'chrome-linux/headless_shell', 'chrome-linux64/headless_shell',
        'chrome-mac/headless_shell',
      ]) {
        const p = path.join(pwRoot, entry.name, ...exe.split('/'));
        if (fs.existsSync(p)) candidates.push({ p, v: (Number(entry.name.split('-')[1]) || 0) + 10000 });
      }
    }
  }

  for (const p of [
    '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/snap/bin/chromium',
  ]) if (fs.existsSync(p)) candidates.push({ p, v: 1 });

  const programFiles = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  for (const base of programFiles) {
    for (const p of [
      path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]) if (fs.existsSync(p)) candidates.push({ p, v: 1 });
  }

  candidates.sort((a, b) => b.v - a.v);
  if (candidates.length) return candidates[0].p;
  throw new Error('No Chromium executable found. Set WCGA_CHROMIUM or install Playwright Chromium.');
}
