interface LocalDatabaseOptions {
  factory?: IDBFactory;
  name: string;
  upgrade(database: IDBDatabase): void;
  unavailable: string;
  blocked: string;
  failed: string;
}

export function createLocalDatabase(options: LocalDatabaseOptions) {
  let connection: Promise<IDBDatabase> | undefined;
  let disconnect: ((reason: Error) => void) | undefined;

  async function open(): Promise<IDBDatabase> {
    if (connection) return connection;
    const factory = options.factory ?? globalThis.indexedDB;
    if (!factory) throw new Error(options.unavailable);
    const request = factory.open(options.name, 1);
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const forget = () => {
        if (connection !== opening) return;
        connection = undefined;
        disconnect = undefined;
      };
      const fail = (reason: Error) => { forget(); reject(reason); };
      disconnect = fail;
      request.onupgradeneeded = () => options.upgrade(request.result);
      request.onerror = () => fail(request.error ?? new Error(options.failed));
      request.onblocked = () => fail(new Error(options.blocked));
      request.onsuccess = () => {
        const database = request.result;
        if (connection !== opening) { database.close(); return; }
        const close = () => { forget(); database.close(); };
        database.onversionchange = close;
        database.onclose = forget;
        disconnect = close;
        resolve(database);
      };
    });
    connection = opening;
    return opening;
  }

  return { open, close(reason = new Error(options.failed)) { disconnect?.(reason); } };
}
