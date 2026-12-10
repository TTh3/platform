/** Set only by the effective-scope token exchange callback, never consent grants. */
export const TOKEN_SCOPE_VERSION = 1 as const;
export function hasCurrentTokenScopeVersion(props: unknown): boolean {
  return (
    !!props &&
    typeof props === "object" &&
    !Array.isArray(props) &&
    (props as Record<string, unknown>).tokenScopeVersion === TOKEN_SCOPE_VERSION
  );
}
