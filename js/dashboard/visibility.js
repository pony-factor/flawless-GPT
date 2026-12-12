(() => {
  // Legacy visibility preference is handled by dashboard/content.js so that
  // repository search can remain available without the repository grid.
  // Remove the former blanket hiding style if it is present.
  document.getElementById("ghrc-hide-repository-dashboard-style")?.remove();
  document.documentElement?.removeAttribute("data-ghrc-hide-repository-dashboard");
})();
