/**
 * AGENT MANAGEMENT OPENED BY CLUB NAME (2026-12-18). AgentAssignmentPanel sends
 * its clubId to fn_can_manage_club_assignments(uuid) and PlayerSearch compares
 * its own with club_members.club_id (uuid). Both were handed the route slug.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  clubUuid: '11111111-1111-4111-8111-111111111111',
  assignmentClub: vi.fn(),
  searchClub: vi.fn(),
  getAgents: vi.fn(),
  setCreditLimit: vi.fn(),
  updateAgentStatus: vi.fn(),
  updateAgentRole: vi.fn(),
  createAgent: vi.fn(),
  reversibleDistributions: vi.fn(),
  claimBackDistribution: vi.fn(),
  confirmDialog: vi.fn(),
  eligibleMembers: vi.fn(),
  rpc: vi.fn(),
  isMounted: { current: true },
  reportError: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock('../../src/services/AgentService', () => ({
  AgentService: {
    getAgents: (...args: unknown[]) => mocks.getAgents(...args),
    setCreditLimit: (...args: unknown[]) => mocks.setCreditLimit(...args),
    updateAgentStatus: (...args: unknown[]) => mocks.updateAgentStatus(...args),
    updateAgentRole: (...args: unknown[]) => mocks.updateAgentRole(...args),
    createAgent: (...args: unknown[]) => mocks.createAgent(...args),
    reversibleDistributions: (...args: unknown[]) => mocks.reversibleDistributions(...args),
    claimBackDistribution: (...args: unknown[]) => mocks.claimBackDistribution(...args),
  },
}));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'owner-a' } }),
}));
vi.mock('../../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: vi.fn() }));
vi.mock('../../src/hooks/useIsMounted', () => ({
  useIsMounted: () => mocks.isMounted,
}));
vi.mock('../../src/hooks/useSwipeTabs', () => ({ useSwipeTabs: () => ({}) }));
vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUID: () => Promise.resolve(mocks.clubUuid),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: mocks.reportError }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/core/MasterBus', () => {
  const channel = { on: vi.fn(), subscribe: vi.fn() };
  channel.on.mockReturnValue(channel);
  channel.subscribe.mockReturnValue(channel);
  return {
    masterBus: {
      getOrCreateChannel: vi.fn(() => channel),
      removeRegisteredChannel: vi.fn(),
      subscribeDebounced: vi.fn(() => vi.fn()),
      emit: vi.fn(),
    },
  };
});
vi.mock('../../src/lib/supabase', () => ({
  supabase: { rpc: (...args: unknown[]) => mocks.rpc(...args), from: vi.fn() },
}));
vi.mock('../../src/components/layouts/StandardContentLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('../../src/components/common/ConfirmModal', () => ({
  default: ({ isOpen, onConfirm }: { isOpen: boolean; onConfirm: () => void }) =>
    isOpen ? <button onClick={onConfirm}>Confirm Agent Action</button> : null,
}));
vi.mock('../../src/components/common/confirmDialog', () => ({
  confirmDialog: (...args: unknown[]) => mocks.confirmDialog(...args),
}));
vi.mock('../../src/components/agent/ChipTransferModal', () => ({
  default: ({ isOpen, onTransferComplete }: { isOpen: boolean; onTransferComplete: () => void }) =>
    isOpen ? <button onClick={onTransferComplete}>Complete Transfer</button> : null,
}));
vi.mock('../../src/components/agent/AgentTree', () => ({ default: () => null }));
vi.mock('../../src/components/agent/CommissionHistoryModal', () => ({ default: () => null }));
vi.mock('../../src/components/agent/DistributionHistory', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentAnalyticsDashboard', () => ({ default: () => null }));
vi.mock('../../src/components/agent/PlayerInviteModal', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentCommissionDashboard', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentAssignmentPanel', () => ({
  default: ({ clubId }: { clubId: string }) => {
    mocks.assignmentClub(clubId);
    return <p>Assignment Panel</p>;
  },
}));
vi.mock('../../src/components/agent/AgentCashoutPanel', () => ({ default: () => null }));
vi.mock('../../src/components/admin/PlayerSearch', () => ({
  PlayerSearch: ({ clubId }: { clubId: string }) => {
    mocks.searchClub(clubId);
    return <p>Player Search</p>;
  },
}));
vi.mock('../../src/services/MembershipService', () => ({
  MembershipService: {
    getEligibleForPromotion: (...args: unknown[]) => mocks.eligibleMembers(...args),
  },
}));
vi.mock('../../src/services/CreditService', () => ({ CreditService: {} }));
vi.mock('../../src/services/PermissionService', () => ({ PermissionService: {} }));
vi.mock('../../src/services/IntegrityActionService', () => ({
  adminRemovePlayerFromClubTables: vi.fn(),
  liveSeatTableIds: vi.fn(),
}));
vi.mock('../../src/lib/export', () => ({ exportToCSV: vi.fn() }));

import AgentManagementPage from '../../src/pages/AgentManagementPage';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAgents.mockResolvedValue([]);
  mocks.reversibleDistributions.mockResolvedValue([]);
  mocks.eligibleMembers.mockResolvedValue([]);
  mocks.rpc.mockResolvedValue({ data: null, error: null });
});
afterEach(cleanup);

describe('Agent Management opened by club name', () => {
  it.each([
    ['Hierarchy', 'Assignment Panel', mocks.assignmentClub],
    ['Players', 'Player Search', mocks.searchClub],
  ])('%s receives the club id, never the name in the address', async (tab, panel, received) => {
    render(
      <MemoryRouter initialEntries={['/clubs/shark-club/agents']}>
        <Routes>
          <Route path="/clubs/:clubId/agents" element={<AgentManagementPage />} />
        </Routes>
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByRole('tab', { name: tab }));
    expect(await screen.findByText(panel)).toBeInTheDocument();
    await waitFor(() => expect(received).toHaveBeenCalled());
    expect(new Set(received.mock.calls.map(([club]) => club))).toEqual(new Set([mocks.clubUuid]));
  });
});
