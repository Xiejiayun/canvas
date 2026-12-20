import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';

/** Real editor interactions; the explicit harness only supplies persistence and inspection. */
export async function runModelingChecks(page, output) {
  const button = name => page.getByRole('button', {name, exact: true});
  const field = name => page.getByLabel(name, {exact: true});
  const document = () => page.evaluate(() => globalThis.sceneBrowserTest.document());
  const check = async (label, action) => {console.log(`Scene modeling: ${label}`); await action();};
  const details = async title => {
    const summary = page.locator('summary').filter({hasText: new RegExp(`^${title}$`)});
    if (!await summary.evaluate(element => element.parentElement.open)) await summary.click();
  };
  const rename = async name => {await field('对象名称').fill(name); await field('对象名称').press('Tab');};
  const numeric = async (label, value) => {await field(label).fill(value); await field(label).press('Enter');};
  let baseId, sliderId, rotorId, frameId, definitionId, booleanId, saved;

  await check('explicit upgrade preserves undo and enables all modeling panels', async () => {
    await page.getByTestId('placement-3').click();
    await button('启用完整建模').click();
    assert.equal((await document()).version, 10);
    await button('撤销 Ctrl+Z').click(); assert.equal((await document()).version, 1);
    await button('重做 Ctrl+Shift+Z').click(); assert.equal((await document()).version, 10);
    for (const name of ['空间原型', '组件', '机构与角度', '布尔运算', '约束轮廓与拉伸', '旋转成形']) {
      assert.equal(await page.getByRole('heading', {name, exact: true}).count(), 1);
    }
  });
  await check('parameter source and numeric rejection/rounding', async () => {
    await button('创建长度参数').click(); await button('创建参数箱体').click(); await rename('Block A');
    await numeric('位置（米） X', '1.23456789');
    const before = (await document()).scene.nodes;
    await field('位置（米） X').focus(); await field('位置（米） X').press('Tab');
    assert.deepEqual((await document()).scene.nodes, before);
    await numeric('缩放 X', '-1'); assert.equal(await field('缩放 X').inputValue(), '1');
    await numeric('位置（米） X', '0');
    // At this point the empty modeling placement contains exactly one solid.
    // STL certifies that closed solid; later intersecting assemblies must reject.
    await button('导出当前内容').click(); const count = await page.evaluate(() => globalThis.sceneBrowserTest.downloads.length);
    await button('二进制 STL · 毫米 / Z 向上').click(); await page.waitForFunction(count => globalThis.sceneBrowserTest.downloads.length === count + 1, count);
    assert.ok((await page.getByRole('region', {name: '导出检查结果', exact: true}).textContent()).includes('STL'));
    const file = await page.evaluate(() => globalThis.sceneBrowserTest.downloads.at(-1)), stl = Buffer.from(file.base64, 'base64');
    assert.equal(stl.length, 84 + stl.readUInt32LE(80) * 50); assert.equal(stl.readUInt32LE(80), 12);
    await writeFile(resolve(output, 'modeling-single-solid.stl'), stl); await button('关闭导出检查').click();
    await field('新箱体宽度').fill('20 mm'); await field('新箱体高度').fill('20 mm'); await field('新箱体深度').fill('100 mm');
    await button('创建参数箱体').click(); await rename('Block B'); await numeric('位置（米） X', '0.05');
    assert.equal(Object.keys((await document()).scene.parameters).length, 1);
    const exprField = field('width 表达式');
    const initialFormatted = await exprField.inputValue();
    await exprField.fill('120 +'); await exprField.press('Tab');
    await page.locator('.error-banner').waitFor();
    assert.equal(await page.evaluate(() => globalThis.sceneBrowserTest.canClose()), false);
    assert.equal(await button('保存').isDisabled(), true);
    await page.getByTestId('close-editor').click();
    assert.equal(await page.getByTestId('host-error').textContent(), 'Finish input first');
    assert.equal(await exprField.inputValue(), '120 +');
    await exprField.focus(); await exprField.press('Escape');
    assert.equal(await exprField.inputValue(), initialFormatted);
    assert.equal(await page.evaluate(() => globalThis.sceneBrowserTest.canClose()), true);
    await exprField.fill('unknown_param'); await exprField.press('Tab');
    assert.equal(await page.evaluate(() => globalThis.sceneBrowserTest.canClose()), false);
    await button('重置 width 表达式').click();
    assert.equal(await exprField.inputValue(), initialFormatted);
    assert.equal(await page.evaluate(() => globalThis.sceneBrowserTest.canClose()), true);
    await page.evaluate(() => globalThis.sceneBrowserTest.clearError());
  });
  await check('editable Boolean result and unapplied form close/switch guard', async () => {
    const nodes = (await document()).scene.nodes;
    const a = Object.keys(nodes).find(id => nodes[id].name === 'Block A'), b = Object.keys(nodes).find(id => nodes[id].name === 'Block B');
    await field('新布尔输入 A').selectOption(a); await field('新布尔输入 B').selectOption(b);
    await button('创建布尔结果').click(); await rename('Bracket solid');
    booleanId = Object.keys((await document()).scene.nodes).find(id => id !== a && id !== b);
    await field('布尔运算').selectOption('union'); await field('布尔运算').press('Tab');
    assert.equal(await page.evaluate(() => globalThis.sceneBrowserTest.canClose()), false);
    assert.equal(await button('保存').isDisabled(), true);
    await page.getByTestId('close-editor').click(); assert.equal(await page.getByTestId('host-error').textContent(), 'Finish input first');
    assert.equal(await page.locator('.canvas-scene-preview').count(), 0);
    await page.getByTestId('placement-0').click(); assert.equal((await page.getByTestId('scene-editor').getAttribute('data-version')), 'initial-modeling');
    await button('重置布尔修改').click(); assert.equal(await page.evaluate(() => globalThis.sceneBrowserTest.canClose()), true);
    assert.equal((await document()).scene.nodes[booleanId].operation, 'subtract');
    await field('布尔运算').selectOption('union'); await button('应用布尔修改').click();
    assert.equal((await document()).scene.nodes[booleanId].operation, 'union');
  });
  await check('shared component, fixed root, prismatic and revolute joints', async () => {
    await field('新组件名称').fill('Bracket'); await button('从选中实体创建组件').click();
    definitionId = Object.keys((await document()).scene.components)[0];
    await button('创建组件实例').click(); await rename('Fixed base'); await button('固定实例').click();
    let nodes = (await document()).scene.nodes; baseId = Object.keys(nodes).find(id => nodes[id].name === 'Fixed base');
    await button('创建组件实例').click(); await rename('Slider');
    nodes = (await document()).scene.nodes; sliderId = Object.keys(nodes).find(id => nodes[id].name === 'Slider');
    await details('创建命名基准系'); await field('新建基准组件定义').selectOption(definitionId); await button('创建命名基准').click();
    frameId = Object.keys((await document()).scene.componentFrames)[0];
    await details('创建移动副');
    await field('移动副父实例').selectOption(baseId); await field('移动副父基准系').selectOption(frameId);
    await field('移动副子实例').selectOption(sliderId); await field('移动副子基准系').selectOption(frameId);
    await field('新建位置 q（mm）').fill('20'); await button('建立移动副').click();
    assert.equal(Object.values((await document()).scene.joints)[0].q, .02);
    await button('创建组件实例').click(); await rename('Rotor');
    nodes = (await document()).scene.nodes; rotorId = Object.keys(nodes).find(id => nodes[id].name === 'Rotor');
    await details('创建转动副');
    await field('转动副父实例').selectOption(sliderId); await field('转动副父基准系').selectOption(frameId);
    await field('转动副子实例').selectOption(rotorId); await field('转动副子基准系').selectOption(frameId);
    await field('新建角度 q（度）').fill('30'); await button('建立转动副').click();
    const joints = Object.values((await document()).scene.joints);
    assert.deepEqual(joints.map(joint => joint.type).sort(), ['prismatic', 'revolute']);
    assert.ok(Math.abs(joints.find(joint => joint.type === 'revolute').q - Math.PI / 6) < 1e-12);
    assert.ok((await field('有固定根的装配自由度').textContent()).includes('2 个自由度'));
  });
  await check('interference analysis uses the current editable assembly', async () => {
    await button('选择 Fixed base').click(); await button('选择 Slider').click({modifiers: ['Shift']});
    await details('干涉与净空');
    await button('检查选中实体').click(); await page.getByRole('region', {name: '干涉分析结果', exact: true}).waitFor();
    assert.ok(await page.getByRole('region', {name: '干涉分析结果', exact: true}).getAttribute('data-fingerprint'));
  });
  await check('constrained sketch, extrusion and draft apply survive panel collapse', async () => {
    await button('创建轮廓并拉伸').click();
    const content = await document(), extrusion = Object.values(content.scene.nodes).find(node => node.kind === 'extrusion');
    assert.ok(extrusion); assert.ok(Object.keys(content.scene.sketchConstraints[extrusion.sketchId].constraints).length > 10);
    await field('轮廓名称').fill('Editable sketch'); await field('轮廓名称').press('Tab');
    assert.equal(await page.evaluate(() => globalThis.sceneBrowserTest.canClose()), false);
    await button('收起属性面板').click();
    assert.equal(await page.evaluate(() => globalThis.sceneBrowserTest.canClose()), false);
    assert.equal(await button('保存').isDisabled(), true);
    await button('属性').click();
    assert.equal(await field('轮廓名称').inputValue(), 'Editable sketch');
    await button('应用轮廓').click();
    assert.equal((await document()).scene.sketches[extrusion.sketchId].name, 'Editable sketch');
    assert.equal(await page.evaluate(() => globalThis.sceneBrowserTest.canClose()), true);
    await button('创建轮廓并旋转').click();
    assert.ok(Object.values((await document()).scene.nodes).some(node => node.kind === 'revolve'));
  });
  await check('orthographic camera and temporary precision measurement', async () => {
    await field('工作视图').selectOption('top');
    assert.equal(await page.getByTestId('scene-editor').getAttribute('data-camera-mode'), 'top');
    await button('保存当前视角').click(); assert.equal((await document()).scene.views.default.projection, 'orthographic');
    await field('工作视图').selectOption('front');
    await button('另存为新视角').click();
    assert.equal(Object.keys((await document()).scene.views).length, 2);
    const before = await document(); await button('测量').click(); await button('测量 X 尺寸').click();
    assert.ok(Number(await field('测量距离').getAttribute('data-distance')) > 0);
    await button('关闭测量').click(); assert.deepEqual(await document(), before);
  });
  await check('parameterized room, workstations and clearance protection', async () => {
    await details('房间与南门洞'); await button('创建房间与门洞').click();
    await details('桌面与椅子占位'); await button('创建工位排列').click();
    await details('走道保护体'); await button('创建走道保护体').click();
    assert.equal((await document()).scene.clearanceZones.length, 1);
    await details('检查走道'); await button('检查保护区域').click();
    await page.getByRole('region', {name: '走道检查结果', exact: true}).waitFor({timeout: 60000});
    const result = page.getByRole('region', {name: '走道检查结果', exact: true});
    // This combined CAD + room scene exceeds the shared bounded analysis ledger.
    // It must display unknown with its reason, never a false all-clear result.
    assert.equal(await result.getAttribute('data-status'), 'unknown', await result.textContent());
    assert.match(await result.textContent(), /budget_exceeded|exceeds.*limit/);
    await page.screenshot({path: resolve(output, 'modeling-space.png')});
    await page.getByTestId('placement-5').click(); await button('启用完整建模').click();
    await details('房间与南门洞'); await button('创建房间与门洞').click();
    await details('桌面与椅子占位'); await button('创建工位排列').click();
    await details('走道保护体'); await button('创建走道保护体').click();
    await details('检查走道'); await button('检查保护区域').click();
    await result.waitFor({timeout: 60000}); assert.equal(await result.getAttribute('data-status'), 'clear', await result.textContent());
    assert.equal(await result.getAttribute('data-candidate-count'), await result.getAttribute('data-checked-count'));
    await button('保存').click(); await page.waitForFunction(() => globalThis.document.querySelector('[data-testid="scene-editor"]')?.getAttribute('data-dirty') === 'false');
    await page.getByTestId('placement-3').click(); await page.waitForFunction(() => globalThis.sceneBrowserTest.value().revisionId === 'initial-modeling');
  });
  await check('intersecting STL rejection, GLB report and native version 10 archive', async () => {
    const rejectedCount = await page.evaluate(() => globalThis.sceneBrowserTest.downloads.length);
    await button('导出当前内容').click(); await button('二进制 STL · 毫米 / Z 向上').click(); await page.locator('.error-banner').waitFor();
    assert.match(await page.locator('.error-banner').textContent(), /intersect|touch|Boolean|相交|接触/);
    assert.equal(await page.evaluate(() => globalThis.sceneBrowserTest.downloads.length), rejectedCount);
    assert.equal(await button('重新选择缺失模型').count(), 0);
    await button('关闭错误提示').click();
    await page.locator('.error-banner').waitFor({state: 'detached'});
    assert.equal(await page.getByTestId('scene-editor').isVisible(), true);
    for (const [label, report] of [['GLB · 仅几何与材质', 'GLB'], ['原生 ZIP · 完整场景', null]]) {
      await button('导出当前内容').click(); const count = await page.evaluate(() => globalThis.sceneBrowserTest.downloads.length);
      await button(label).click(); await page.waitForFunction(count => globalThis.sceneBrowserTest.downloads.length === count + 1, count, {timeout: 60000});
      if (report) {const region = page.getByRole('region', {name: '导出检查结果', exact: true}); await region.waitFor(); assert.ok((await region.textContent()).includes(report)); await button('关闭导出检查').click();}
    }
    const files = await page.evaluate(() => globalThis.sceneBrowserTest.downloads.slice(-2));
    assert.equal(Buffer.from(files[0].base64, 'base64').readUInt32LE(0), 0x46546c67);
    await writeFile(resolve(output, 'modeling.glb'), Buffer.from(files[0].base64, 'base64'));
    await writeFile(resolve(output, 'modeling.scene.zip'), Buffer.from(files[1].base64, 'base64'));
    saved = await document(); await button('保存').click();
    await page.waitForFunction(() => globalThis.document.querySelector('[data-testid="scene-editor"]')?.getAttribute('data-dirty') === 'false');
    await page.getByTestId('close-editor').click(); await page.locator('.canvas-scene-preview canvas').waitFor();
    const previewViews = page.locator('.canvas-scene-preview__views button');
    assert.equal(await previewViews.count(), 2);
    assert.equal(await previewViews.nth(0).getAttribute('aria-pressed'), 'true');
    await page.evaluate(() => { globalThis.__previewCanvas = globalThis.document.querySelector('.canvas-scene-preview canvas'); });
    await page.evaluate(() => globalThis.sceneBrowserTest.rerenderPreviewClone());
    assert.equal(await page.evaluate(() => globalThis.__previewCanvas === globalThis.document.querySelector('.canvas-scene-preview canvas')), true);
    const beforeViewSwitch = await page.locator('.canvas-scene-preview canvas').screenshot();
    await previewViews.nth(1).click();
    assert.equal(await previewViews.nth(1).getAttribute('aria-pressed'), 'true');
    await page.evaluate(() => new Promise(done => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(() => done(true)))));
    const afterViewSwitch = await page.locator('.canvas-scene-preview canvas').screenshot();
    assert.equal(beforeViewSwitch.equals(afterViewSwitch), false);
    await page.getByTestId('reopen-editor').click(); await page.locator('.canvas-scene-editor:not(.canvas-scene-preview) canvas').waitFor();
    assert.deepEqual(await document(), saved);
    await page.getByTestId('placement-4').click();
    // Switching first awaits draft persistence. The previous placement is already
    // v10, so a version-only wait can succeed before the new editor is bound.
    await page.waitForFunction(() => globalThis.sceneBrowserTest.value().revisionId === globalThis.sceneBrowserTest.values[4].revisionId
      && globalThis.sceneBrowserTest.draft()?.placementId === 'placement-4');
    assert.equal(await page.getByTestId('scene-editor').getAttribute('data-dirty'), 'false');
    await field('导入模型文件').setInputFiles(resolve(output, 'modeling.scene.zip'));
    // waitForFunction treats an async predicate's Promise as truthy before its
    // decoded value resolves. Wait for the import's synchronous UI state, then
    // compare the entire decoded document below.
    await page.waitForFunction(() => globalThis.document.querySelector('[data-testid="scene-editor"]')?.getAttribute('data-dirty') === 'true');
    assert.deepEqual(await document(), saved);
    await button('保存').click(); await page.waitForFunction(() => globalThis.sceneBrowserTest.value().content.version === 10);
  });
  await check('read-only modeling blocks writes and retains all source features', async () => {
    const sketchId = Object.keys(saved.scene.sketches)[0];
    const sketchNode = Object.values(saved.scene.nodes).find(node => (node.kind === 'extrusion' || node.kind === 'revolve') && node.sketchId === sketchId);
    await button(`选择 ${sketchNode.name}`).click();
    await field('编辑轮廓').selectOption(sketchId);
    await field('轮廓名称').fill('Unapplied sketch after permission change'); await field('轮廓名称').press('Tab');
    // Pending forms already disable Save, so it cannot signal the read-only transition.
    assert.equal(await button('保存').isDisabled(), true);
    await page.evaluate(() => globalThis.sceneBrowserTest.setReadOnly(true));
    await page.getByText('场景已变为只读，未应用的表单修改仍保留。', {exact: true}).waitFor();
    assert.equal(await button('创建参数箱体').isDisabled(), true);
    assert.equal(await button('创建布尔结果').isDisabled(), true);
    assert.equal(await button('重新载入轮廓').isDisabled(), true);
    assert.equal(await page.evaluate(() => globalThis.sceneBrowserTest.canClose()), false);
    await page.getByTestId('close-editor').click(); assert.equal(await page.getByTestId('host-error').textContent(), 'Finish input first');
    await button('放弃表单修改').click();
    await page.waitForFunction(() => globalThis.sceneBrowserTest.canClose());
    assert.equal(await field('轮廓名称').inputValue(), saved.scene.sketches[sketchId].name);
    assert.equal(await button('保存').isDisabled(), true);
    assert.equal(await field('轮廓名称').isDisabled(), true);
    assert.deepEqual(await document(), saved);
    await page.getByTestId('close-editor').click(); await page.locator('.canvas-scene-preview canvas').waitFor();
    await page.getByTestId('reopen-editor').click(); await page.locator('.canvas-scene-editor:not(.canvas-scene-preview) canvas').waitFor();
    assert.deepEqual(await document(), saved);
    await page.evaluate(() => globalThis.sceneBrowserTest.setReadOnly(false));
    await page.screenshot({path: resolve(output, 'modeling-roundtrip.png')});
  });
  return ['explicit v1-to-v10 upgrade and undo', 'parameter source and numeric roundtrip', 'editable Boolean result', 'unapplied form close/switch guard',
    'shared components and fixed/prismatic/revolute assembly', 'interference analysis', 'constraint sketch and extrusion/revolve', 'orthographic and temporary measurement',
    'room/workstation/clearance tools', 'real STL/GLB diagnostics', 'v10 native ZIP/CAS/reopen roundtrip', 'read-only modeling', 'read-only pending form discard and close'];
}
