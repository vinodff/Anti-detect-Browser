#!/usr/bin/env node
/**
 * GhostStack setup script
 * Run: node scripts/setup.js
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function log(msg) {
  console.log(`\x1b[36m[setup]\x1b[0m ${msg}`);
}
function ok(msg) {
  console.log(`\x1b[32m[✓]\x1b[0m ${msg}`);
}
function warn(msg) {
  console.log(`\x1b[33m[!]\x1b[0m ${msg}`);
}
function err(msg) {
  console.log(`\x1b[31m[✗]\x1b[0m ${msg}`);
}

// Check Node version
const nodeVersion = parseInt(process.version.slice(1).split('.')[0]);
if (nodeVersion < 20) {
  err(`Node.js 20+ required, found ${process.version}`);
  process.exit(1);
}
ok(`Node.js ${process.version}`);

// Check Docker
try {
  execSync('docker --version', { stdio: 'pipe' });
  ok('Docker found');
} catch {
  err('Docker not found. Install Docker Desktop: https://docs.docker.com/get-docker/');
  process.exit(1);
}

// Check docker compose
try {
  execSync('docker compose version', { stdio: 'pipe' });
  ok('Docker Compose found');
} catch {
  err('Docker Compose v2 not found. Update Docker Desktop.');
  process.exit(1);
}

// Create .env if not exists
const envPath = path.join(ROOT, '.env');
const envExamplePath = path.join(ROOT, '.env.example');
if (!fs.existsSync(envPath)) {
  fs.copyFileSync(envExamplePath, envPath);
  warn('.env created from .env.example — EDIT IT before running docker compose up');
  warn('Especially: POSTGRES_PASSWORD, REDIS_PASSWORD, MASTER_PASSWORD');
} else {
  ok('.env already exists');
}

// Create data directories
const dirs = [
  path.join(ROOT, 'data', 'profiles'),
  path.join(ROOT, 'data', 'media'),
];
for (const dir of dirs) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    ok(`Created ${dir}`);
  }
}

// Install npm deps
log('Installing dependencies (this may take a minute)...');
try {
  execSync('npm install', { cwd: ROOT, stdio: 'inherit' });
  ok('Dependencies installed');
} catch {
  err('npm install failed');
  process.exit(1);
}

console.log('\n\x1b[32m✓ GhostStack setup complete!\x1b[0m\n');
console.log('Next steps:');
console.log('  1. Edit \x1b[36m.env\x1b[0m with your passwords');
console.log('  2. Run \x1b[36mnpm run up\x1b[0m to start all services');
console.log('  3. Open \x1b[36mhttp://localhost:3000\x1b[0m for the dashboard\n');
