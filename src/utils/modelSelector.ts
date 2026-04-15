import { type SelectedModel, type CavemanLevel } from "../state/store.js";

/**
 * Select a model from session messages, prioritizing user messages over assistant.
 * Returns the first user model found, or the first assistant model if no user model.
 */
export function selectModelFromSession(
  messages: Array<{ info: any }>,
  defaultCaveman?: CavemanLevel
): SelectedModel | null {
  let userModel: SelectedModel | null = null;
  let assistantModel: SelectedModel | null = null;

  for (const msg of messages) {
    const info = msg?.info;
    if (!info) continue;

    if (info.role === "user" && info.model?.providerID && info.model?.modelID && !userModel) {
      userModel = {
        providerID: info.model.providerID,
        modelID: info.model.modelID,
        displayName: `${info.model.providerID}/${info.model.modelID}`,
      };
    }

    if (info.role === "assistant" && info.providerID && info.modelID && !assistantModel) {
      assistantModel = {
        providerID: info.providerID,
        modelID: info.modelID,
        displayName: `${info.providerID}/${info.modelID}`,
      };
    }
  }

  return userModel || assistantModel;
}
