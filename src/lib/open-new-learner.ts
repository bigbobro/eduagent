const NEW_LEARNER_URL = '/settings#learner-name';

/** Toolbar and native menu "new child": open the settings section that creates profiles. */
export function openNewLearner(router: { push: (url: string) => void }): void {
  if (window.location.pathname !== '/settings') {
    router.push(NEW_LEARNER_URL);
    return;
  }
  // The settings page switches sections on hashchange, which a push within the same page does not fire.
  // pushState keeps the history entry known to the Next router; assigning location.hash would break Back.
  window.history.pushState(null, '', NEW_LEARNER_URL);
  window.dispatchEvent(new Event('hashchange'));
  // Already in the child section: nothing remounts, so move the cursor here.
  document.getElementById('learner-name')?.focus();
}
