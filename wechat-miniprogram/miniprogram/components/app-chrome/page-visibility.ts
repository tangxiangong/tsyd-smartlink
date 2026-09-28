import { createContext, useContext } from "react";

/** Retained pages stay mounted, but must suspend page-owned work while hidden. */
export const PageVisibilityContext = createContext(true);
export function usePageVisible(): boolean {
  return useContext(PageVisibilityContext);
}
