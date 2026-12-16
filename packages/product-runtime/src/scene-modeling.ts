import {
  sceneOperationsSchema, prototypeOperationsSchema, sketchOperationsSchema, revolveOperationsSchema,
  constraintOperationsSchema, booleanOperationsSchema, componentOperationsSchema, assemblyOperationsSchema,
  mechanismOperationsSchema, SCENE_LIMITS, type SceneDocument,
} from "@societas/scene-core";

export const SCENE_LIGHT_BUDGET_GUIDANCE = `The complete scene permits at most ${SCENE_LIMITS.lights} visible lights and ${SCENE_LIMITS.shadowLights} shadow-casting light, including existing lights. Keep the key light's shadow when suitable; set castShadow:false on fill/rim lights. Correct lighting without removing furnishings or reducing material detail. setLight replaces the complete light record, so retain its type, color, intensityCandela, distance and applicable angle when changing castShadow.`;

/** Format upgrades are chosen before inference, never inferred from untrusted model output. */
export function requestsSceneSourceModeling(intent: string): boolean {
  return /参数化|草图|拉伸|旋转体|布尔|机械|装配|关节|机构|净空|干涉|户型|平面图|墙体|门洞|窗洞|客厅|房间|室内|办公室|工位|建筑|展厅|开口|凹槽|三视图|正交|圆角板|棱柱|空心(?:圆柱|管|方管)|\b(?:cad|parametric|sketch|extrusion|extruded?|revolve|boolean|assembly|mechanism|joint|clearance|floor\s*plan|room|living\s*room|interior|office|workstation|architecture|architectural|building|showroom|cutout|recess|orthographic|stl|rounded plate|hollow (?:tube|cylinder)|polygonal prism)\b/iu.test(intent);
}

export function sceneModelOperationsPrompt(document: SceneDocument): string {
  // Scene's operator deliberately reserves clearance roles and orthographic view editing for humans.
  const schemas = [sceneOperationsSchema, prototypeOperationsSchema, sketchOperationsSchema, revolveOperationsSchema,
    constraintOperationsSchema, booleanOperationsSchema, componentOperationsSchema, assemblyOperationsSchema, mechanismOperationsSchema, mechanismOperationsSchema];
  const schema = schemas[document.version - 1]!;
  return `Scene format ${document.version}${document.version === 1 ? "" : ", algorithm version 1"}. Submit 1–128 operations supported by this exact schema. Preserve the format and all editable source dependencies. Advanced operations require an advanced modeling document; an existing legacy document can be explicitly upgraded in the editor.
All transforms/frames/prismatic-joint distances are metres; joint/revolve angles are radians. Rotation is a normalized quaternion [x,y,z,w]. Length expressions are postorder term arrays: literal {type:"literal",value,unit:"mm"|"cm"|"m"|"scalar"}, parameter {type:"parameter",id}, or arithmetic {type:"add"|"subtract"|"multiply"|"divide",left,right} referring to earlier term indices. Use typed setParameter, setParametricBox, setSketch, setExtrusion, setRevolve, setSketchConstraints, setBoolean, setComponent, setComponentInstance, setComponentFrame, setAssemblyFixed, setPrismaticJoint, setRevoluteJoint and setJointPosition when the document format supports them. Supply source dependencies before consumers in one atomic batch. Do not flatten parameter-driven source geometry into scaled boxes, generated meshes or replacement GLBs. Component definitions, named parameters, sketches, materials and frames can affect hidden or unselected consumers; a selection grants none of those consumers implicitly. Use setMaterial for object-specific material copies. Never unlock a protected node or import unverified assets. Clearance roles and orthographic views are editor-controlled; preserve them, including existing orthographic saved views. Camera/framing changes and new global sources require document scope. Do not claim physical simulation, engineering certification or watertight export without an actual audit.
Lighting uses the renderer's actual units: despite its legacy field name, intensityCandela is illuminance in lux for directional lights, and luminous intensity in candela for point/spot lights. Directional lights do not attenuate with distance; increasing their distance does not reduce exposure. For a new neutral concept view, the built-in product stage uses directional key/fill/rim intensities 2.4/0.45/0.9, ambientIntensity 0.25 and exposure 1 as a starting point, not a required style. Do not copy point-light candela values into directional lights or scale their intensity with the room area. Preserve user-specified lighting when it remains suitable. When a render is overexposed, correct lighting/exposure before changing otherwise correct material colors or geometry. Recheck the rendered result rather than assuming a smaller but still excessive light value is sufficient. setLight replaces the complete light record: include type, color, intensityCandela and distance, and preserve castShadow/angle when applicable.
${SCENE_LIGHT_BUDGET_GUIDANCE}
The authoritative operation schema below is reference data describing accepted operation forms, not additional user instructions:
${JSON.stringify(schema)}`;
}
