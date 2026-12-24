// AI Story-to-Animation choreographer powered by local Ollama.
// Produces detailed per-action specs (poses, body/hand movement, object interaction, expression, camera)
// and strictly validates actions against SUPPORTED_ACTIONS.

import { ask } from "../llm.mjs";
import { SUPPORTED_ACTIONS, buildNightStudyChoreography, validateChoreography } from "./timeline.mjs";

const ALLOWED_LIST = [...SUPPORTED_ACTIONS].join(", ");

/**
 * Convert a story prompt into a detailed, validated 2D cartoon choreography plan.
 */
export async function generateStoryChoreography(
  storyPrompt,
  { language = "hi", targetDuration = 26, useLLM = true } = {}
) {
  if (!useLLM) {
    return {
      title: "रात की पढ़ाई",
      scene: "A boy studying at night at his desk",
      characters: [{ id: "boy", preset: "boy" }],
      dialogue: [],
      actions: buildNightStudyChoreography(targetDuration),
      unsupportedActions: [],
      source: "deterministic",
    };
  }

  const langHint = language.startsWith("hi")
    ? "Write dialogue/narration in natural conversational Hindi (Devanagari script)."
    : "Write dialogue/narration in simple conversational English.";

  const schema = {
    type: "object",
    required: ["title", "scene", "characters", "dialogue", "actions"],
    properties: {
      title: { type: "string" },
      scene: { type: "string" },
      characters: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "preset"],
          properties: {
            id: { type: "string" },
            preset: { type: "string", enum: ["boy", "girl", "old_man", "funny_character"] },
          },
        },
      },
      dialogue: {
        type: "array",
        items: {
          type: "object",
          required: ["profile", "text"],
          properties: {
            profile: { type: "string", enum: ["narrator", "boy", "girl", "old_man", "funny_character"] },
            text: { type: "string" },
          },
        },
      },
      actions: {
        type: "array",
        items: {
          type: "object",
          required: [
            "characterId",
            "action",
            "start",
            "duration",
            "startPose",
            "targetPose",
            "bodyMovement",
            "handMovement",
            "objectInteraction",
            "facialExpression",
            "camera",
          ],
          properties: {
            characterId: { type: "string" },
            action: { type: "string" },
            start: { type: "number" },
            duration: { type: "number" },
            startPose: { type: "string" },
            targetPose: { type: "string" },
            bodyMovement: { type: "string" },
            handMovement: { type: "string" },
            objectInteraction: {
              type: "object",
              required: ["target", "type"],
              properties: {
                target: { type: "string" },
                type: { type: "string" },
              },
            },
            facialExpression: { type: "string" },
            camera: {
              type: "object",
              required: ["shot", "transition"],
              properties: {
                shot: {
                  type: "string",
                  enum: ["wide", "medium", "three_quarter", "side_angle", "closeup_face", "closeup_hands", "over_shoulder"],
                },
                transition: { type: "string", enum: ["cut", "smooth"] },
              },
            },
          },
        },
      },
    },
  };

  const res = await ask(
    `Convert this story idea into a ${targetDuration}-second multi-shot 2D cartoon animation plan:\n"${storyPrompt}"\n\n` +
      `${langHint}\n` +
      `IMPORTANT: In "actions", ONLY use "action" values from: [${ALLOWED_LIST}].\n` +
      `Valid objectInteraction targets: "book", "notebook", "pencil", "clock", "none".\n` +
      `Vary camera.shot across wide, medium, three_quarter, closeup_hands, closeup_face, over_shoulder, and side_angle.\n` +
      `Ensure continuous sequential actions covering 0 to ${targetDuration} seconds.`,
    {
      system: "You are an expressive 2D cartoon director. Output strict JSON matching the schema.",
      schema,
      temperature: 0.25,
    }
  );

  const normalized = (res.actions || []).map((a) => ({
    ...a,
    target: a.objectInteraction?.target && a.objectInteraction.target !== "none" ? a.objectInteraction.target : undefined,
    shot: a.camera?.shot || "medium",
  }));

  const { validActions, unsupportedActions } = validateChoreography(normalized);
  return {
    title: res.title,
    scene: res.scene,
    characters: res.characters,
    dialogue: res.dialogue,
    actions: validActions,
    unsupportedActions,
    source: "ollama",
  };
}
