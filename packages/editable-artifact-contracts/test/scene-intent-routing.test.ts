import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeKindForIntent } from "../src/metadata.js";

test("nativeKindForIntent routes natural 3D, spatial, architectural, and product modeling intents to scene", () => {
  const scenePrompts = [
    "设计一个胡桃木桌面音箱模型",
    "做一个户型模型，120平",
    "生成开放式办公室的空间布局模型",
    "做一个人体工学椅的产品建模",
    "创建一个实体模型用于打样",
    "设计三维客厅空间",
    "制作立体建筑沙盘模型",
    "设计一款降噪耳机模型",
    "Build a walnut speaker product model",
    "Create an architectural massing model",
    "Create an architectural model of a courtyard house",
    "Generate a 3D model of a desk lamp",
    "Design a spatial layout for a 6m by 5m studio",
    "Build a spatial model with furniture",
    "Create a floor plan model with doorway cutouts",
    "Create a room layout model for an office",
    "Product modeling for an aluminum enclosure",
  ];
  for (const prompt of scenePrompts) {
    assert.equal(nativeKindForIntent(prompt), "scene", `Expected "scene" for prompt: ${prompt}`);
  }
});

test("nativeKindForIntent preserves 2D App, UI, Website, Dashboard, Poster, and Diagram routes", () => {
  const posterPrompts = [
    "设计一张音乐节海报",
    "3D风格的产品宣传海报",
    "Create a 3D poster for an exhibition",
    "Design an event flyer",
  ];
  for (const prompt of posterPrompts) {
    assert.equal(nativeKindForIntent(prompt), "poster", `Expected "poster" for prompt: ${prompt}`);
  }

  const nonNativePrompts = [
    "设计一个3D模型预览网站",
    "开发户型模型展示小程序",
    "创建智能音箱控制App界面",
    "做一个空间布局仪表盘",
    "Create a 3D model viewer app",
    "Build a product model configurator website",
    "Design a spatial layout dashboard UI",
    "Create a mobile app interface for room planning",
    "画一个电商订单领域模型类图",
    "画一张系统架构图",
    "绘制微服务部署图",
    "Create a domain model diagram",
    "Create a data model for checkout",
    "Create a state machine diagram",
    "Draw a flowchart for user onboarding",
    "Explain assembly instructions",
  ];
  for (const prompt of nonNativePrompts) {
    assert.equal(nativeKindForIntent(prompt), undefined, `Expected undefined for prompt: ${prompt}`);
  }
});
