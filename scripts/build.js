const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const backendDir = path.join(rootDir, 'backend');
const frontendDir = path.join(rootDir, 'frontend');
const distDir = path.join(frontendDir, 'dist');

function walkJs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJs(p));
    else if (entry.name.endsWith('.js')) out.push(p);
  }
  return out;
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === 'dist' || entry.name === 'package.json') continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

console.log('1. Validating backend JavaScript syntax...');
const backendFiles = walkJs(backendDir);
for (const file of backendFiles) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}
console.log(`   Checked ${backendFiles.length} backend JS files.`);

console.log('2. Validating frontend JavaScript syntax...');
const frontendFiles = walkJs(frontendDir);
for (const file of frontendFiles) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}
console.log(`   Checked ${frontendFiles.length} frontend JS files.`);

console.log('3. Building frontend/dist bundle...');
fs.rmSync(distDir, { recursive: true, force: true });
copyDir(frontendDir, distDir);
const manifest = {
  builtAt: new Date().toISOString(),
  backendFiles: backendFiles.length,
  frontendFiles: frontendFiles.length
};
fs.writeFileSync(path.join(distDir, 'build-manifest.json'), JSON.stringify(manifest, null, 2));
console.log('   Build complete:', manifest);
