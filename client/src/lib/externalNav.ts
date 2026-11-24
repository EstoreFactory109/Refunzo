/** NavigationManager.NavigateTo(absoluteUrl): leaves the SPA with a full page navigation. */
export function navigateExternal(url: string): void {
  window.location.assign(url);
}
