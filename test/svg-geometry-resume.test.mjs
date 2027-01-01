import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngine,restoreEngine} from '../src/index.js';

test('SVG standalone affine matrices and points retain real values and receiver identity across fresh restoration',async()=>{
  const e=await createEngine({pool:false});
  try{
    e.loadNativeDocument('<svg id="diagram"><g id="viewport"></g></svg>');
    assert.deepEqual(e.eval(`(()=>{const svg=document.querySelector('#diagram');globalThis.matrix=svg.createSVGMatrix().translate(10,20).scaleNonUniform(2,3);globalThis.point=svg.createSVGPoint();point.x=4;point.y=5;const transformed=point.matrixTransform(matrix);const inverse=transformed.matrixTransform(matrix.inverse());const identity=svg.createSVGMatrix();return [matrix instanceof SVGMatrix,point instanceof SVGPoint,Object.prototype.toString.call(point),matrix.a,matrix.d,matrix.e,matrix.f,transformed.x,transformed.y,Math.round(inverse.x*1e9)/1e9,Math.round(inverse.y*1e9)/1e9,identity.a,identity.d,identity.e,point.x,point.y]})()`),[true,true,'[object SVGPoint]',2,3,10,20,18,35,4,5,1,1,0,4,5]);
    assert.throws(()=>e.eval('matrix.scale(0).inverse()'),/InvalidStateError/);
    const snapshot=e.snapshotFull();e.dispose();const r=await restoreEngine(snapshot,{pool:false});
    try{assert.deepEqual(r.eval(`(()=>{matrix.e=12;const p=point.matrixTransform(matrix);const q=p.matrixTransform(matrix.inverse());return [p.x,p.y,Math.round(q.x*1e9)/1e9,Math.round(q.y*1e9)/1e9,matrix.a,matrix.d,point instanceof SVGPoint]})()`),[20,35,4,5,2,3,true]);}finally{r.dispose()}
  }finally{e.dispose()}
});
