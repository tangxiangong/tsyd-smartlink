import type { LocalizedText } from "./i18n";

export type ConnectionFeedbackState = {
  generation: number;
  message: LocalizedText | null;
};

export type ConnectionFeedbackAction =
  | { type: "reset"; generation: number }
  | {
      type: "report";
      generation: number;
      source: "connection-flow" | "session";
      message: LocalizedText;
    };

export const initialConnectionFeedback: ConnectionFeedbackState = {
  generation: 0,
  message: null,
};

export function reduceConnectionFeedback(
  state: ConnectionFeedbackState,
  action: ConnectionFeedbackAction,
): ConnectionFeedbackState {
  if (action.type === "reset") {
    return {
      generation: action.generation,
      message: null,
    };
  }

  if (
    action.source === "session" ||
    action.generation !== state.generation
  ) {
    return state;
  }

  return {
    ...state,
    message: action.message,
  };
}
