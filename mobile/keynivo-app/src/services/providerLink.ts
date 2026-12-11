import type { AccountCredential, ProviderLink, SocialProvider, createKeynivoAccountClient } from './keynivoAccount.ts';
import type { VaultEntry } from '../vault/format.ts';

export type LinkSelection = { provider: SocialProvider; choice: 'merge' | 'replace' };
export type LinkAttempt = LinkSelection & { proof: ProviderLink; userId: string; vaultId: string };
export type LinkPreview = {
  attempt: LinkAttempt;
  source: { revision: number; targetId: string | null; entryCount: number };
  expectedRevision: number;
  local: VaultEntry[];
};

export async function readProviderLinkPreview(
  client: Pick<ReturnType<typeof createKeynivoAccountClient>, 'previewProviderLink' | 'getVault'>,
  credential: AccountCredential,
  attempt: LinkAttempt,
  getLocalEntries: () => VaultEntry[],
  signal: AbortSignal,
): Promise<LinkPreview | null> {
  const source = await client.previewProviderLink(credential, attempt.provider, attempt.proof, signal);
  if (!source || signal.aborted) return null;
  const current = await client.getVault(credential, signal);
  if (signal.aborted) return null;
  return {
    attempt,
    source: { revision: source.revision, targetId: source.targetId, entryCount: source.entries.length },
    expectedRevision: current.revision,
    local: getLocalEntries(),
  };
}

export function hasReplacementBackup({ source }: LinkPreview) {
  return source.targetId !== null && source.revision > 0 && source.entryCount > 0;
}
