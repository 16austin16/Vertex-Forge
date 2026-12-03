// Builds dist/Vertex Forge-win32-x64/Vertex Forge.exe   (npm run dist)
// Files stay unpacked (no asar): the converter must be runnable and updatable inside the app folder.
import { packager } from '@electron/packager';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');
const built = path.join(out, 'Vertex Forge-win32-x64');

// A rebuild replaces the folder: keep a newer converter that was installed from inside the packaged app.
const toolRel = path.join('tools', 'gta-textures', 'bin');
const packagedBin = path.join(built, 'resources', 'app', toolRel);
const sourceBin = path.join(root, toolRel);
const mtime = (d) => { try { return fs.statSync(path.join(d, 'vf-gtatex.exe')).mtimeMs; } catch { return 0; } };
if (mtime(packagedBin) > mtime(sourceBin) + 1000) {
  fs.cpSync(packagedBin, sourceBin, { recursive: true, preserveTimestamps: true });
  console.log('kept the newer converter from the packaged app');
}

const [dir] = await packager({
  dir: root, out, name: 'Vertex Forge', platform: 'win32', arch: 'x64', overwrite: true, asar: false, prune: true,
  icon: path.join(root, 'assets', 'icon.ico'),
  win32metadata: { ProductName: 'Vertex Forge', FileDescription: 'Vertex Forge', CompanyName: 'Vertex Forge' },
  // not needed at run time
  ignore: [/^\/dist($|\/)/, /^\/external($|\/)/, /^\/\.git($|\/)/, /^\/\.github($|\/)/, /^\/\.claude($|\/)/, /^\/scripts($|\/)/, /^\/DESIGN_NOTES\.local\.md$/, /^\/\.mcp\.json$/, /^\/tools\/gta-textures\/(src|test|obj)($|\/)/, /\.log$/],
});
console.log('built', path.join(dir, 'Vertex Forge.exe'));
