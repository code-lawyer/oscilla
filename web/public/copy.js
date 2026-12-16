const button = document.getElementById('copy');
const promptText = document.getElementById('prompt');
const message = document.getElementById('message');

// Copy exactly what the user reviewed. No connection or permission is created here.
button.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(promptText.textContent);
    message.textContent = '已复制。发送给你的 AI 后，才表示你同意本次只读访问。';
  } catch {
    const selection = window.getSelection();
    selection?.selectAllChildren(promptText);
    message.textContent = '浏览器未允许复制。请手动复制上方提示词，再发送给你的 AI。';
  }
});
button.hidden = false;
