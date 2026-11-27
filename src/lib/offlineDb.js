import { openDB } from 'idb'

const DB_NAME = 'inventario-gaiolas'

export const dbPromise = openDB(DB_NAME, 2, {
  upgrade(db) {
    if (!db.objectStoreNames.contains('pendentes')) db.createObjectStore('pendentes', { keyPath: 'id' })
    if (!db.objectStoreNames.contains('carros')) db.createObjectStore('carros', { keyPath: 'id' })
    if (!db.objectStoreNames.contains('usuarios')) db.createObjectStore('usuarios', { keyPath: 'id' })
    if (!db.objectStoreNames.contains('locais')) db.createObjectStore('locais', { keyPath: 'id' })
  },
})

export async function putCache(store, items) {
  const db = await dbPromise
  const tx = db.transaction(store, 'readwrite')
  await tx.store.clear()
  await Promise.all(items.map((item) => tx.store.put(item)))
  await tx.done
}

export async function getCache(store) {
  return (await dbPromise).getAll(store)
}

export async function addPending(record) {
  return (await dbPromise).put('pendentes', record)
}

export async function getPending() {
  return (await dbPromise).getAll('pendentes')
}

export async function removePending(id) {
  return (await dbPromise).delete('pendentes', id)
}
