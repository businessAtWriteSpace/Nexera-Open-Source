import { revoke as revokeAppleWatch, revokeOtherOwners as revokeOtherAppleWatchOwners } from '../../modules/keynivo-watch';
import { revoke as revokeWearWatch, revokeOtherOwners as revokeOtherWearWatchOwners } from '../../modules/keynivo-wear';

export async function revokeWatchSync(owner?: string) {
  await Promise.all([revokeAppleWatch(owner), revokeWearWatch(owner)]);
}

export async function revokeOtherWatchOwners(owner: string) {
  await Promise.all([revokeOtherAppleWatchOwners(owner), revokeOtherWearWatchOwners(owner)]);
}
