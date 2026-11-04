import { describe, expect, it } from 'vitest';
import {
  applyOperations, cloneDocument, createAssetImport, createEmptyDocument, createEmptyPrototypeDocument,
  createEmptySketchDocument, createEmptyRevolveDocument, createEmptyConstraintDocument, createEmptyBooleanDocument,
  createEmptyComponentDocument, createEmptyAssemblyDocument, createEmptyMechanismDocument, createEmptySpaceDocument,
  decodeDraft, decodeSceneValue, decodeSnapshot, encodeDraft, encodeSnapshot, exportNative, importNative,
  evaluateSceneGeometry, migrateToSpace, snapshotFromValue, validateDocument, verifyDocumentAssets, type SceneDocument,
} from '../src/index.js';
import { triangleFixture } from './glb-fixtures.js';
import { resourceFixture } from './resource-fixture.js';
import { enclosureFixture } from './doctype-scene/boolean-fixtures.js';
import { mechanismFixture, radians } from './doctype-scene/mechanism-fixtures.js';

const factories = [createEmptyDocument, createEmptyPrototypeDocument, createEmptySketchDocument, createEmptyRevolveDocument,
  createEmptyConstraintDocument, createEmptyBooleanDocument, createEmptyComponentDocument, createEmptyAssemblyDocument,
  createEmptyMechanismDocument, createEmptySpaceDocument];

describe('Versioned Scene documents retain the Canvas persistence boundary', () => {
  it.each(factories.map((factory, index) => [index + 1, factory] as const))('round-trips v%i through Canvas snapshots, drafts and portable archives', async (version, factory) => {
    const document = factory(), snapshot = encodeSnapshot(document);
    expect(decodeSceneValue(snapshot, snapshot.length)).toMatchObject({ format: 'canvas-scene-snapshot', version: 1, document: { version } });
    expect(decodeSnapshot(snapshot)).toEqual(document);
    const draft = encodeDraft(document, new Map());
    expect(encodeDraft(document, new Map())).toEqual(draft);
    expect((await decodeDraft(draft)).document).toEqual(document);
    expect((await importNative(await exportNative(document, async () => { throw new Error('No resource reads expected'); }))).document).toEqual(document);
  });

  it('copies advanced source state while retaining authorized resource identity and rejecting forged descriptors', async () => {
    const bytes = triangleFixture().bytes, imported = await createAssetImport(bytes, 'Triangle');
    imported.operation.asset.blob = resourceFixture(imported.operation.asset.sha256, bytes.length);
    const source = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const migrated = migrateToSpace(source), stored = decodeSnapshot(encodeSnapshot(migrated));
    expect(stored.scene.assets).toEqual(source.scene.assets);
    const reads: unknown[] = [];
    await verifyDocumentAssets(stored, async reference => { reads.push(reference); return bytes; });
    expect(reads).toEqual([imported.operation.asset.blob]);
    for (const patch of [{ hash: `sha256:${'0'.repeat(64)}` }, { sizeBytes: bytes.length + 1 }, { mediaType: 'text/plain' }, { kind: 'unidocs-sblob' }]) {
      const invalid = cloneDocument(stored);
      Object.assign(invalid.scene.assets[imported.assetId]!.blob!, patch);
      expect(() => validateDocument(invalid)).toThrow();
      expect(() => snapshotFromValue(invalid)).toThrow();
    }
    const portable = await importNative(await exportNative(stored, async () => bytes));
    expect(portable.document.version).toBe(10);
    expect(portable.document.scene.assets[imported.assetId]!.blob).toBeNull();
    expect(() => encodeSnapshot(portable.document)).toThrow('Upload every pending asset');
  });

  it('preserves editable Boolean source and articulated component geometry through native archives and drafts', async () => {
    for (const document of [enclosureFixture(), mechanismFixture({ q: radians(45) }), migrateToSpace(mechanismFixture({ q: radians(30) }))]) {
      const expected = evaluateSceneGeometry(document), before = encodeSnapshot(document);
      const archive = await exportNative(document, async () => { throw new Error('No external assets'); });
      const reopened = (await importNative(archive)).document;
      expect(reopened).toEqual(document);
      if (reopened.version === 1) throw new Error('The archive lost its feature format');
      expect(evaluateSceneGeometry(reopened)).toEqual(expected);
      const recovered = (await decodeDraft(encodeDraft(document, new Map()))).document;
      expect(recovered).toEqual(document);
      expect(encodeSnapshot(document)).toEqual(before);
    }
  });

  it('rejects unknown document and geometry algorithm versions without rewriting the source', () => {
    const source = createEmptySpaceDocument(), before = encodeSnapshot(source);
    for (const invalid of [{ ...source, version: 11 }, { ...source, algorithmVersion: 2 }]) {
      expect(() => validateDocument(invalid)).toThrow();
      expect(() => encodeSnapshot(invalid as SceneDocument)).toThrow();
    }
    expect(encodeSnapshot(source)).toEqual(before);
  });
});
