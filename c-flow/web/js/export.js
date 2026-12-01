export async function exportFile(name, content) {
  const file = new File([content], name, { type: 'application/json' });
  // Downloads remain available on browsers without file sharing.
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.download = name;
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return 'download';
}
