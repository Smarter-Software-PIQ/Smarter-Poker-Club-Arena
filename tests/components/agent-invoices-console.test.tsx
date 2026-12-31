import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getAgentInvoices: vi.fn(),
  processPayment: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock('../../src/services/CreditService', () => ({
  CreditService: {
    getAgentInvoices: mocks.getAgentInvoices,
    processPayment: mocks.processPayment,
  },
  OWED_INVOICE_STATUSES: new Set(['pending', 'partial', 'overdue']),
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: mocks.reportError,
}));

import AgentInvoicesPanel from '../../src/components/agent/AgentInvoicesPanel';

type InvoiceStatus = 'pending' | 'partial' | 'paid' | 'overdue' | 'disputed' | 'void';

function invoice(status: InvoiceStatus, id: string, amountRemaining = 1299.99) {
  return {
    id,
    agentId: 'agent-a',
    agentName: 'Agent',
    periodStart: '2026-09-21T00:00:00.000Z',
    periodEnd: '2026-09-27T00:00:00.000Z',
    debtOwed: 1599.99,
    amountPaid: 300,
    amountRemaining,
    status,
    dueDate: '2026-10-01T00:00:00.000Z',
    createdAt: '2026-09-28T00:00:00.000Z',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('AgentInvoicesPanel console', () => {
  it('counts only genuinely owed rows and prints compact title-cased invoice data', async () => {
    mocks.getAgentInvoices.mockResolvedValue([
      invoice('pending', 'pending'),
      invoice('disputed', 'disputed'),
      invoice('void', 'void'),
    ]);

    render(<AgentInvoicesPanel agentId="agent-a" />);

    await screen.findByRole('list', { name: 'Credit Invoice History' });
    expect(screen.getByText('1 Due')).toBeDefined();
    expect(screen.getByText('Pending')).toBeDefined();
    expect(screen.getByText('Disputed')).toBeDefined();
    expect(screen.getByText('Void')).toBeDefined();
    expect(screen.getAllByText('1,299.99', { exact: false })).toHaveLength(3);
    expect(screen.getAllByText('Awaiting Your Club To Mark This Paid')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('1299.99');
  });

  it('treats a malformed successful list as unavailable rather than empty', async () => {
    mocks.getAgentInvoices.mockResolvedValue(null);

    render(<AgentInvoicesPanel agentId="agent-a" />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Invoices Unavailable');
    expect(screen.queryByText(/No Invoices\. Weekly Invoices/)).toBeNull();
    expect(mocks.reportError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Invoice list is unavailable' }),
      'AgentInvoicesPanel.load',
      { agentId: 'agent-a' }
    );
  });

  it('gives the billed agent nothing that settles the bill', async () => {
    mocks.getAgentInvoices.mockResolvedValue([invoice('overdue', 'overdue')]);

    render(<AgentInvoicesPanel agentId="agent-a" />);

    expect(await screen.findByText('Awaiting Your Club To Mark This Paid')).toBeDefined();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(mocks.processPayment).not.toHaveBeenCalled();
  });
});
