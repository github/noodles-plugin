import { joinSession, createCanvas, CanvasError } from "@github/copilot-sdk/extension";
import { createDocCanvas } from "./canvas.mjs";

let session;
const config = createDocCanvas({ createCanvas, CanvasError, getSession: () => session });
session = await joinSession(config);
