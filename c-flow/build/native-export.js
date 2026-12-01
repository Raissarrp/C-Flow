import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export async function exportFile(name, content) {
  const { uri } = await Filesystem.writeFile({
    path: 'backups/' + name, data: content, directory: Directory.Cache,
    encoding: Encoding.UTF8, recursive: true
  });
  await Share.share({ title: 'Backup do C-Flow', files: [uri], dialogTitle: 'Salvar ou compartilhar o backup' });
  return 'share';
}
