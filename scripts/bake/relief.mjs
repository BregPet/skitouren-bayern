// Use the Blender executable, or a Python interpreter with the official bpy wheel.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./relief.py', import.meta.url));
const python = process.env.BLENDER_PYTHON;
const args = python ? [script] : ['--background', '--factory-startup', '--python-exit-code', '1', '--python', script];
const result = spawnSync(python || 'blender', args, { stdio: 'inherit' });
if (result.error) {
  console.error(`Could not start ${python || 'blender'}: ${result.error.message}`);
}
process.exitCode = result.status ?? 1;
