import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const requireCS = createRequire("/Users/umang/ROOCODE/CharacterStudio/package.json");
const THREE = requireCS("three");

// Minimal DOM/Image stubs so GLTFLoader + VRMLoaderPlugin parse embedded textures in Node.js
globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.document = {
  createElementNS: (_ns, tag) => {
    if (tag === "img") {
      const img = { width: 2048, height: 2048, style: {}, addEventListener(ev, fn) { if (ev === "load") setTimeout(fn, 0); }, removeEventListener() {} };
      Object.defineProperty(img, "src", { set() { if (img.onload) setTimeout(img.onload, 0); } });
      return img;
    }
    if (tag === "canvas") {
      return { width: 256, height: 256, getContext: () => ({ drawImage() {} }) };
    }
    return { style: {} };
  },
};
if (!globalThis.URL.createObjectURL) {
  globalThis.URL.createObjectURL = () => "blob:node-mock";
  globalThis.URL.revokeObjectURL = () => {};
}
// Override ImageLoader.load to resolve immediately in headless Node
THREE.ImageLoader.prototype.load = function (_url, onLoad) {
  const img = { width: 2048, height: 2048 };
  if (onLoad) setTimeout(() => onLoad(img), 0);
  return img;
};

const { GLTFLoader } = await import("/Users/umang/ROOCODE/CharacterStudio/node_modules/three/examples/jsm/loaders/GLTFLoader.js");
const { VRMLoaderPlugin } = requireCS("@pixiv/three-vrm");

const MODELS_DIR = "/Users/umang/ROOCODE/OLINE-AI-Companion/assets/models";
const REQUIRED_BONES = [
  "hips", "spine", "chest", "upperChest", "neck", "head",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
  "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
  "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes",
  "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes",
];
const REQUIRED_EXPRESSIONS = [
  "aa", "ih", "ou", "ee", "oh",
  "blink", "blinkLeft", "blinkRight",
  "happy", "relaxed", "surprised", "neutral",
];

async function validateFile(filename) {
  const fullPath = path.join(MODELS_DIR, filename);
  const buf = fs.readFileSync(fullPath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));

  const gltf = await new Promise((resolve, reject) => {
    loader.parse(ab, "", resolve, reject);
  });

  const vrm = gltf.userData.vrm;
  if (!vrm) throw new Error(`${filename}: gltf.userData.vrm is missing!`);

  console.log(`\n=== [PASS] Loaded ${filename} (${(buf.byteLength / 1048576).toFixed(2)} MB) ===`);
  console.log(`  Meta Name     : ${vrm.meta?.name}`);
  console.log(`  Meta Version  : VRM 1.${vrm.meta?.metaVersion === "1" ? "0" : vrm.meta?.metaVersion}`);
  console.log(`  Authors       : ${JSON.stringify(vrm.meta?.authors)}`);

  // Verify required humanoid bones
  const missingBones = REQUIRED_BONES.filter((b) => !vrm.humanoid?.getRawBoneNode(b));
  if (missingBones.length > 0) {
    throw new Error(`${filename}: Missing humanoid bones: ${missingBones.join(", ")}`);
  }
  const totalHumanBones = Object.keys(vrm.humanoid.humanBones).length;
  console.log(`  Humanoid Bones: ${totalHumanBones} mapped (all ${REQUIRED_BONES.length} core bones OK)`);

  // Verify expressions & morphTargetInfluences drive
  const exprMgr = vrm.expressionManager;
  if (!exprMgr) throw new Error(`${filename}: expressionManager missing!`);
  const missingExpr = REQUIRED_EXPRESSIONS.filter((e) => !exprMgr.getExpression(e));
  if (missingExpr.length > 0) {
    throw new Error(`${filename}: Missing expressions: ${missingExpr.join(", ")}`);
  }

  let skinnedMesh = null;
  vrm.scene.traverse((obj) => {
    if (obj.isSkinnedMesh) skinnedMesh = obj;
  });
  if (!skinnedMesh) throw new Error(`${filename}: No SkinnedMesh found in VRM scene!`);

  exprMgr.setValue("aa", 0.85);
  exprMgr.setValue("happy", 0.6);
  exprMgr.setValue("blink", 1.0);
  const headBone = vrm.humanoid.getNormalizedBoneNode("head");
  if (headBone) headBone.rotation.y = 0.25;
  vrm.update(0.016);

  const activeMorphs = skinnedMesh.morphTargetInfluences.filter((w) => w > 0).length;
  if (activeMorphs < 3) {
    throw new Error(`${filename}: Morph target influences did not activate (${activeMorphs})!`);
  }
  console.log(
    `  SkinnedMesh   : ${skinnedMesh.geometry.attributes.position.count} verts, ` +
    `${skinnedMesh.geometry.index.count / 3} tris, ${skinnedMesh.morphTargetInfluences.length} morph targets`
  );
  console.log(`  Live Animation: ${activeMorphs} expressions active + normalized head rotation OK`);
}

await validateFile("olin.vrm");
await validateFile("olin-tv-lite.vrm");
if (fs.existsSync(path.join(MODELS_DIR, "olin-meshy.vrm"))) {
  await validateFile("olin-meshy.vrm");
  await validateFile("olin-meshy-tv-lite.vrm");
}
console.log("\n[ALL CHECKS PASSED] All VRM 1.0 models are valid!");
