import { createContext, useContext } from "react";

export const AppThemeContext = createContext(false);

export function useAppDarkTheme(): boolean {
  return useContext(AppThemeContext);
}
