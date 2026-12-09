import { joinSession, createCanvas, CanvasError } from "@github/copilot-sdk/extension";
import { createDocCanvas } from "./canvas.mjs";

let session;
const controller = createDocCanvas({ createCanvas, CanvasError, getSession: () => session });
session = await joinSession({ hooks: controller.hooks, canvases: controller.canvases });
void controller.rehydrateSavedPanels().catch(() => {});
