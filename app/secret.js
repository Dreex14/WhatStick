'use strict';
// Clave maestra de WhatStick para cifrar la sesión de WhatsApp.
//
// Es una clave aleatoria de 256 bits guardada en disco protegida con DPAPI de Windows
// (ámbito del usuario actual): solo tu usuario de Windows en este PC puede recuperarla.
// No depende de la clave interna de Electron/Chromium, que puede cambiar entre versiones o
// compilaciones de la app, así que la sesión sigue funcionando tras actualizar WhatStick.
// Cada archivo de la sesión se cifra con AES-256-GCM (autenticado) y un IV aleatorio.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const MAGIC = Buffer.from('WSK1');
const ENTROPY = 'WhatStick:sesion:v1';

// DPAPI mediante PowerShell (incluido en Windows): los datos van por la entrada estándar.
function dpapi(op, data) {
  const script = `Add-Type -AssemblyName System.Security; ` +
    `$d = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); ` +
    `$e = [Text.Encoding]::UTF8.GetBytes('${ENTROPY}'); ` +
    `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${op}($d, $e, 'CurrentUser'))`;
  return new Promise((resolve, reject) => {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const p = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 && out.trim() ? resolve(Buffer.from(out.trim(), 'base64')) : reject(new Error('DPAPI: ' + (err.trim().split('\n')[0] || code)))));
    p.stdin.end(data.toString('base64'));
  });
}

/** Devuelve la clave maestra (la crea la primera vez). */
async function masterKey(dir) {
  const file = path.join(dir, 'clave-sesion.dpapi');
  if (fs.existsSync(file)) {
    const key = await dpapi('Unprotect', fs.readFileSync(file));
    if (key.length !== 32) throw new Error('La clave de la sesión está dañada');
    return key;
  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file + '.tmp', await dpapi('Protect', key));
  fs.renameSync(file + '.tmp', file);
  return key;
}

/**
 * Cifrado de la sesión. legacy: descifrado del formato anterior (safeStorage de Electron),
 * solo para migrar archivos antiguos.
 */
function makeCipher(key, legacy) {
  return {
    encrypt: async (str) => {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([c.update(String(str), 'utf8'), c.final()]);
      return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]);
    },
    decrypt: async (buf) => {
      if (buf.subarray(0, 4).equals(MAGIC)) {
        const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(4, 16));
        d.setAuthTag(buf.subarray(16, 32));
        return Buffer.concat([d.update(buf.subarray(32)), d.final()]).toString('utf8');
      }
      if (!legacy) throw new Error('Formato de sesión desconocido');
      return legacy(buf);
    },
    isLegacy: (buf) => !buf.subarray(0, 4).equals(MAGIC),
  };
}

module.exports = { masterKey, makeCipher, dpapi };
