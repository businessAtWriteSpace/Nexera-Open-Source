import { supportsWearVaultSync, syncVault } from '../../modules/keynivo-wear/index.ts';
import type { VaultEntry } from '../vault/format';
import { readAccountCredential } from './keynivoAccount.ts';
import { readCloudConnection, type CloudOwner } from './vaultCloud.ts';
import { watchOwner } from './watchSync.ts';

let publicationQueue = Promise.resolve();

export function syncWearVault(owner: CloudOwner, entries: VaultEntry[], isCurrent: () => boolean) {
  if (!supportsWearVaultSync || !isCurrent()) return Promise.resolve();

  const publication = publicationQueue.then(async () => {
    if (!isCurrent()) return;
    const connection = await readCloudConnection(owner);
    const credential = await readAccountCredential(owner.origin);
    if (credential?.userId !== owner.userId || !isCurrent()) return;
    await syncVault(watchOwner(owner.origin, owner.userId, owner.vaultId), entries, connection?.revision ?? null);
  });
  // Serialize publication with the first send after approval so an older vault cannot arrive last.
  publicationQueue = publication.catch(() => undefined);
  return publication;
}
