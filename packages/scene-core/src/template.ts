// Generated from resources/examples/desk.scene.json; keep the fixture as source of truth.
import { validateDocument, cloneDocument } from './document.js';
import type { SceneDocument } from './types.js';
const desk: SceneDocument = {
  "format": "scene-document",
  "version": 1,
  "scene": {
    "unit": "meter",
    "upAxis": "Y",
    "nodes": {
      "10000000-0000-4000-8000-000000000001": {
        "name": "桌面工作空间",
        "kind": "group",
        "parentId": null,
        "order": 0,
        "visible": true,
        "locked": false,
        "transform": {
          "position": [
            0,
            0,
            0
          ],
          "rotation": [
            0,
            0,
            0,
            1
          ],
          "scale": [
            1,
            1,
            1
          ]
        }
      },
      "10000000-0000-4000-8000-000000000002": {
        "name": "桌面",
        "kind": "primitive",
        "parentId": "10000000-0000-4000-8000-000000000001",
        "order": 0,
        "visible": true,
        "locked": false,
        "transform": {
          "position": [
            0,
            0.73,
            0
          ],
          "rotation": [
            0,
            0,
            0,
            1
          ],
          "scale": [
            1,
            1,
            1
          ]
        },
        "geometry": {
          "type": "box",
          "width": 1.4,
          "height": 0.04,
          "depth": 0.7
        },
        "materialId": "20000000-0000-4000-8000-000000000001"
      },
      "10000000-0000-4000-8000-000000000003": {
        "name": "左支撑",
        "kind": "primitive",
        "parentId": "10000000-0000-4000-8000-000000000001",
        "order": 1,
        "visible": true,
        "locked": false,
        "transform": {
          "position": [
            -0.57,
            0.355,
            0
          ],
          "rotation": [
            0,
            0,
            0,
            1
          ],
          "scale": [
            1,
            1,
            1
          ]
        },
        "geometry": {
          "type": "box",
          "width": 0.08,
          "height": 0.71,
          "depth": 0.58
        },
        "materialId": "20000000-0000-4000-8000-000000000001"
      },
      "10000000-0000-4000-8000-000000000004": {
        "name": "右支撑",
        "kind": "primitive",
        "parentId": "10000000-0000-4000-8000-000000000001",
        "order": 2,
        "visible": true,
        "locked": false,
        "transform": {
          "position": [
            0.57,
            0.355,
            0
          ],
          "rotation": [
            0,
            0,
            0,
            1
          ],
          "scale": [
            1,
            1,
            1
          ]
        },
        "geometry": {
          "type": "box",
          "width": 0.08,
          "height": 0.71,
          "depth": 0.58
        },
        "materialId": "20000000-0000-4000-8000-000000000001"
      },
      "10000000-0000-4000-8000-000000000005": {
        "name": "台灯",
        "kind": "group",
        "parentId": "10000000-0000-4000-8000-000000000001",
        "order": 3,
        "visible": true,
        "locked": false,
        "transform": {
          "position": [
            0.42,
            0.75,
            -0.12
          ],
          "rotation": [
            0,
            0,
            0,
            1
          ],
          "scale": [
            1,
            1,
            1
          ]
        }
      },
      "10000000-0000-4000-8000-000000000006": {
        "name": "底座",
        "kind": "primitive",
        "parentId": "10000000-0000-4000-8000-000000000005",
        "order": 0,
        "visible": true,
        "locked": false,
        "transform": {
          "position": [
            0,
            0.015,
            0
          ],
          "rotation": [
            0,
            0,
            0,
            1
          ],
          "scale": [
            1,
            1,
            1
          ]
        },
        "geometry": {
          "type": "cylinder",
          "radiusTop": 0.09,
          "radiusBottom": 0.09,
          "height": 0.03
        },
        "materialId": "20000000-0000-4000-8000-000000000002"
      },
      "10000000-0000-4000-8000-000000000007": {
        "name": "支架",
        "kind": "primitive",
        "parentId": "10000000-0000-4000-8000-000000000005",
        "order": 1,
        "visible": true,
        "locked": false,
        "transform": {
          "position": [
            0,
            0.19,
            0
          ],
          "rotation": [
            0,
            0,
            0,
            1
          ],
          "scale": [
            1,
            1,
            1
          ]
        },
        "geometry": {
          "type": "cylinder",
          "radiusTop": 0.012,
          "radiusBottom": 0.012,
          "height": 0.32
        },
        "materialId": "20000000-0000-4000-8000-000000000002"
      },
      "10000000-0000-4000-8000-000000000008": {
        "name": "灯罩",
        "kind": "primitive",
        "parentId": "10000000-0000-4000-8000-000000000005",
        "order": 2,
        "visible": true,
        "locked": false,
        "transform": {
          "position": [
            0,
            0.41,
            0
          ],
          "rotation": [
            0,
            0,
            0,
            1
          ],
          "scale": [
            1,
            1,
            1
          ]
        },
        "geometry": {
          "type": "cylinder",
          "radiusTop": 0.04,
          "radiusBottom": 0.13,
          "height": 0.16
        },
        "materialId": "20000000-0000-4000-8000-000000000002"
      },
      "10000000-0000-4000-8000-000000000009": {
        "name": "灯泡光源",
        "kind": "light",
        "parentId": "10000000-0000-4000-8000-000000000005",
        "order": 3,
        "visible": true,
        "locked": false,
        "transform": {
          "position": [
            0.06,
            0.325,
            0
          ],
          "rotation": [
            0,
            0,
            0,
            1
          ],
          "scale": [
            1,
            1,
            1
          ]
        },
        "light": {
          "type": "point",
          "color": "#FFE2B7",
          "intensityCandela": 8,
          "distance": 2
        }
      }
    },
    "materials": {
      "20000000-0000-4000-8000-000000000001": {
        "name": "暖木色",
        "type": "standard",
        "baseColor": "#B58B63",
        "roughness": 0.78,
        "metalness": 0
      },
      "20000000-0000-4000-8000-000000000002": {
        "name": "石墨色",
        "type": "standard",
        "baseColor": "#353A40",
        "roughness": 0.42,
        "metalness": 0.25
      }
    },
    "assets": {},
    "views": {
      "default": {
        "name": "默认视角",
        "projection": "perspective",
        "position": [
          2.2,
          1.6,
          2.3
        ],
        "target": [
          0,
          0.6,
          0
        ],
        "fovDegrees": 45
      }
    },
    "environment": {
      "background": "#F5F5F4",
      "ambientIntensity": 0.4,
      "exposure": 1
    },
    "retiredNodeIds": []
  }
};
export function createDeskDocument(): SceneDocument { return cloneDocument(validateDocument(desk)); }
