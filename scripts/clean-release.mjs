import fs from 'fs';
import path from 'path';

const releaseDir = path.resolve(process.cwd(), 'release');
if (fs.existsSync(releaseDir)) {
  for (const name of fs.readdirSync(releaseDir)) {
    if (
      name.endsWith('.__uninstaller.exe') ||
      name.endsWith('.blockmap') ||
      name === 'builder-debug.yml'
    ) {
      fs.rmSync(path.join(releaseDir, name), { force: true });
      console.log(`Cleaned intermediate artifact: ${name}`);
    }
  }
}
