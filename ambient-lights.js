for (const light of document.querySelectorAll('.ambient-light')) {
  light.style.setProperty('--light-offset-x', `${(Math.random() * 16 - 8).toFixed(2)}vw`);
  light.style.setProperty('--light-offset-y', `${(Math.random() * 16 - 8).toFixed(2)}vh`);
  light.style.setProperty('--light-angle-offset', `${(Math.random() * 18 - 9).toFixed(2)}deg`);
}
