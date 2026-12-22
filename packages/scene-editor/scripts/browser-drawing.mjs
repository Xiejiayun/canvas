import assert from 'node:assert/strict';
import {resolve} from 'node:path';

export async function runDrawingChecks(browser, baseURL, output) {
  const page = await browser.newPage({viewport: {width: 1440, height: 960}}), errors = [], checks = [];
  const button = name => page.getByRole('button', {name, exact: true});
  const field = name => page.getByLabel(name, {exact: true});
  const canvas = page.locator('.viewport canvas');
  const content = () => page.evaluate(() => globalThis.sceneBrowserTest.document());
  const canClose = () => page.evaluate(() => globalThis.sceneBrowserTest.canClose());
  const settle = () => page.evaluate(() => new Promise(done => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(() => done(true)))));
  const checkToolbar = async (selector = '.toolbar button') => {
    await settle();
    const clipped = await page.locator(selector).evaluateAll(buttons => buttons.filter(control => {
      const box = control.getBoundingClientRect(), editor = control.closest('.scene-editor').getBoundingClientRect();
      return box.left < editor.left || box.right > editor.right || box.top < editor.top || box.bottom > editor.bottom
        || !control.contains(control.ownerDocument.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }).map(control => control.ariaLabel || control.title || control.textContent));
    assert.deepEqual(clipped, [], 'Scene toolbar and open menu must stay inside the editor');
  };
  const snapshot = async name => {await settle(); await page.getByTestId('scene-editor').screenshot({path: resolve(output, `${name}.png`)});};
  const point = async (horizontal, vertical) => {
    const rect = await canvas.boundingBox(); assert.ok(rect);
    return [Math.round(rect.x + rect.width * horizontal), Math.round(rect.y + rect.height * vertical)];
  };
  const click = async (horizontal, vertical) => page.mouse.click(...await point(horizontal, vertical));
  const check = label => {checks.push(label); console.log(`Scene drawing: ${label}`);};
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {if (message.type() === 'error') errors.push(message.text());});
  try {
    await page.goto(`${baseURL}/test/browser.html`); await canvas.waitFor({timeout: 60000});
    await page.getByTestId('placement-3').click();
    await page.waitForFunction(() => globalThis.sceneBrowserTest.value().revisionId === 'initial-modeling');
    assert.equal(await button('绘制实体').count(), 0);
    await button('启用完整建模').click();
    const empty = await content();
    await button('绘制实体').click(); await field('工作视图').selectOption('top');
    assert.equal(await canClose(), false);
    for (const action of ['添加', '撤销 Ctrl+Z', '保存', '导出当前内容']) assert.ok(await button(action).isDisabled());
    await button('两点定尺寸').click(); await settle(); await click(0.36, 0.38);
    await page.mouse.move(...await point(0.64, 0.62)); await page.getByText('再点对角。').waitFor();
    assert.ok(await button('创建实体').isDisabled()); await click(0.64, 0.62);
    assert.ok(Number(await field('绘制宽度').inputValue()) > 0);
    assert.ok(Number(await field('绘制进深').inputValue()) > 0);
    await field('绘制宽度').fill('2'); await field('绘制进深').fill('1.4'); await field('绘制拉伸高度').fill('0.3');
    await button('创建实体').click(); await button('选择 矩形').waitFor();
    assert.ok(await canClose()); const base = await content();
    assert.equal(Object.keys(base.scene.nodes).length, 1); assert.equal(Object.keys(base.scene.sketches).length, 1);
    await button('撤销 Ctrl+Z').click(); assert.deepEqual(await content(), empty);
    await page.setViewportSize({width: 320, height: 618}); await checkToolbar();
    await button('重做 Ctrl+Shift+Z').click(); assert.deepEqual(await content(), base);
    check('two-point workplane sizing and atomic undo/redo');
    await button('聚焦选中 F').click();
    for (const size of [{width: 320, height: 618}, {width: 568, height: 370}, {width: 601, height: 570}]) {
      await page.setViewportSize(size); await checkToolbar();
      for (const [action, lastItem] of [['添加', '点光源'], ['导出当前内容', '二进制 STL · 毫米 / Z 向上']]) {
        await button(action).click(); await button(lastItem).waitFor(); await checkToolbar('.toolbar .menu button');
        await page.keyboard.press('Escape'); await button(lastItem).waitFor({state: 'detached'});
        await checkToolbar();
      }
    }
    await page.setViewportSize({width: 1440, height: 960}); await settle();
    check('compact modeling tools, redo and both dropdowns stay within the editor');

    await button('适应全部可见对象').click(); await button('另存为新视角').click();
    const saved = await content(); assert.deepEqual(saved.scene.views.default, base.scene.views.default);
    const [key, top] = Object.entries(saved.scene.views).find(([id]) => id !== 'default');
    assert.equal(top.orientation, 'top');
    await field('工作视图').selectOption('perspective'); await field('保存的视角').selectOption(key);
    assert.equal(await field('工作视图').inputValue(), 'top');
    await button('绘制实体').click(); await button('圆管').click(); await field('绘制内孔半径').fill('0.5');
    assert.ok(await button('创建实体').isDisabled()); await field('绘制内孔半径').press('Escape');
    assert.ok(await canClose()); assert.deepEqual(await content(), saved);
    await button('绘制实体').click(); await button('圆管').click(); await button('贴合表面').click(); await settle();
    await click(0.5, 0.5); await page.getByText('拾取的面', {exact: true}).waitFor({state: 'attached'});
    await field('工作视图').selectOption('perspective'); await snapshot('solid-preview');
    await button('创建实体').click(); await button('选择 圆管').waitFor();
    const model = await content(), ring = Object.values(model.scene.nodes).find(node => node.name === '圆管');
    assert.equal(ring.kind, 'extrusion'); assert.equal(model.scene.sketches[ring.sketchId].holes.length, 1);
    assert.ok(Math.abs(ring.transform.position[1] - 0.3) < 1e-6);
    await field('跳转到建模工具').selectOption({label: '轮廓与拉伸'});
    assert.ok(await page.locator('.sketch-panel').evaluate(panel => panel.getBoundingClientRect().top < globalThis.innerHeight / 2));
    assert.equal(await field('编辑轮廓').inputValue(), ring.sketchId);
    assert.equal(await field('轮廓基准平面').inputValue(), 'XZUp');
    await field('跳转到建模工具').selectOption({label: '属性与变换'});
    await field('搜索场景对象').fill('圆管'); assert.equal(await button('选择 矩形').count(), 0);
    await field('搜索场景对象').fill(''); await button('选择 矩形').waitFor();
    check('orthographic bookmark, invalid dimensions, Escape, face-mounted hollow solid and object filtering');

    await field('保存的视角').selectOption(key); await button('显示网格').click(); await settle();
    const original = await canvas.screenshot();
    for (const mode of ['白模', '线框', '剖切']) {
      await button(mode).click(); await settle();
      assert.equal((await canvas.screenshot()).equals(original), false, mode);
    }
    await field('剖切轴').selectOption('x'); await field('剖切位置').fill('50');
    await button('反转剖切方向').click(); await button('反转剖切方向').click(); await snapshot('section-view');
    await button('测量').click(); await button('表面两点测距').click(); await settle();
    const rect = await canvas.boundingBox();
    const surfacePoint = offset => click(0.5 + offset * rect.height / (top.verticalSpan * rect.width), 0.5);
    await surfacePoint(0.65); await page.getByText(/未命中，请重试/).waitFor();
    await surfacePoint(-0.8); await page.getByText('点击模型表面取点 B', {exact: true}).waitFor();
    await surfacePoint(-0.5); await field('测量距离').waitFor();
    const distance = Number(await field('测量距离').getAttribute('data-distance'));
    assert.ok(Math.abs(distance - 0.3) <= top.verticalSpan / rect.height + 1e-6, `Measured ${distance} m`);
    await field('测量结果单位').selectOption('mm'); assert.match(await field('测量距离').textContent(), / mm$/);
    assert.equal(await page.locator('.measurement-line circle').count(), 2);
    await snapshot('surface-distance'); await button('关闭测量').click();
    assert.deepEqual(await content(), model);
    check('WebGL inspection modes and clipped surface picking with a pixel-bounded distance error');

    await page.evaluate(() => globalThis.sceneBrowserTest.export('png'));
    await button('材质').click(); await settle(); await page.evaluate(() => globalThis.sceneBrowserTest.export('png'));
    assert.ok(await page.evaluate(() => globalThis.sceneBrowserTest.downloads[0].base64 === globalThis.sceneBrowserTest.downloads[1].base64));
    await button('保存').click(); await page.waitForFunction(() => Object.keys(globalThis.sceneBrowserTest.value().content.scene.nodes).length === 2);
    assert.deepEqual(await content(), model);
    check('inspection-independent PNG and native save');

    await page.setViewportSize({width: 510, height: 850}); await button('绘制实体').click(); await button('自由轮廓').click();
    await settle(); const small = await canvas.boundingBox(); assert.ok(small.height > 245);
    await page.mouse.move(...await point(0.28, 0.3)); await page.mouse.down();
    await page.mouse.move(...await point(0.42, 0.32)); await page.mouse.move(...await point(0.28, 0.3)); await page.mouse.up();
    await page.getByText(/已选 0 个顶点/).waitFor();
    await click(0.25, 0.3); await click(0.75, 0.3); await click(0.55, 0.68);
    await button('撤回一点').click(); assert.ok(await button('创建实体').isDisabled()); await click(0.48, 0.74);
    await field('向工作面背侧拉伸').check(); await snapshot('compact-contour'); await button('创建实体').click();
    const contoured = await content();
    assert.equal(Object.keys(contoured.scene.nodes).length, 3);
    assert.equal(Object.values(contoured.scene.nodes).find(node => node.name === '自由轮廓').transform.position[1], -0.25);
    await button('绘制实体').click(); await page.evaluate(() => globalThis.sceneBrowserTest.setReadOnly(true));
    await button('放弃表单修改').waitFor(); assert.equal(await canClose(), false); assert.ok(await button('创建实体').isDisabled());
    await button('放弃表单修改').click(); assert.ok(await canClose()); assert.ok(await button('绘制实体').isDisabled());
    check('compact free contour, drag rejection, point undo and read-only draft protection');
    assert.equal(await page.getByTestId('host-error').textContent(), ''); assert.deepEqual(errors, []);
    return checks;
  } catch (error) {
    await snapshot('drawing-failure'); console.error('Drawing browser errors:', errors); throw error;
  } finally {await page.close();}
}
