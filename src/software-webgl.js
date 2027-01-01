import {readFileSync} from 'node:fs';

/** Explicitly load the bounded affine WebGL2 texture/buffer subset. It is
 * unavailable by default and is not a general conforming WebGL2 driver. */
export function enableExperimentalSoftwareWebGL2(engine) {
  engine.eval(readFileSync(new URL('../assets/software-shader-stage.js',import.meta.url),'utf8'));
  engine.eval(readFileSync(new URL('../assets/software-webgl2.js',import.meta.url),'utf8'));
  engine.eval('__stasisInstallSoftwareWebGL2()');
}
