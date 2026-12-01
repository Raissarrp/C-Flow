function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('modo-onibus', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('study');
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Feche outras abas do C-Flow e atualize esta página.'));
  });
}

export async function openStore(seed) {
  const database = await openDatabase();
  // All mutations read the latest state in a single serialized read/write transaction.
  function run(change) {
    return new Promise((resolve, reject) => {
      const transaction = database.transaction('study', change ? 'readwrite' : 'readonly');
      const store = transaction.objectStore('study');
      const request = store.get('state');
      let result;
      let failure;
      request.onsuccess = () => {
        try {
          result = request.result;
          if (change) {
            result = change(result);
            store.put(result, 'state');
          }
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure || transaction.error || new Error('A gravação foi cancelada.'));
    });
  }
  await run(state => state || { bank: seed, attempts: [], notes: [], readTopics: [], session: null });
  return { read: () => run(), change: run };
}
