const button = document.getElementById('copy');
const promptText = document.getElementById('prompt');
const message = document.getElementById('message');

// Copy exactly what the user reviewed. No connection or permission is created here.
button.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(promptText.textContent);
    message.textContent = message.dataset.copied;
  } catch {
    const selection = window.getSelection();
    selection?.selectAllChildren(promptText);
    message.textContent = message.dataset.manual;
  }
});
button.hidden = false;
