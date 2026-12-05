import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ActionResult, ComputerDetails } from '@atd/agent-contracts';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { changeAppLanguage } from '../../../i18n';
import { ComputerBody } from './computer-body';
import { computerReviewActions } from './computer-review';
import { toolBlock } from './fixtures';

const press = { kind: 'press', effect: 'click', summary: 'Click element 1.1' } as const;
const wait = { kind: 'wait', effect: 'read', summary: 'Wait until textAppears' } as const;
const receipt: ActionResult = {
  actionId: 'receipt',
  completedSteps: 2,
  dispatch: 'settled',
  effect: 'unknown',
  retry: 'after_review',
  evidence: [{ kind: 'text', summary: 'Receipt 1' }],
};

function showReceipt(result: ActionResult, steps: ComputerDetails['steps'] = [press, wait]) {
  const data: ComputerDetails = {
    type: 'computer',
    op: 'act',
    target: 'Example site',
    steps,
    result,
    resourceIds: [],
  };
  const block = toolBlock({
    name: 'computer',
    details: { diff: '', truncated: false, fullOutputPath: '', data },
  });
  render(<ComputerBody block={block} data={data} />, { wrapper: TooltipProvider });
  return computerReviewActions(data);
}

describe('computer receipts', () => {
  it('shows the observed condition for a historical click and wait with an unconfirmed effect', () => {
    expect(showReceipt(receipt)).toEqual({ own: true, actionIds: ['receipt'] });
    expect(screen.getByText('Effect unconfirmed · 2/2 steps')).toBeVisible();
    expect(screen.getByText('Read only · Condition met')).toBeVisible();
    expect(screen.getByText('Receipt 1')).toBeVisible();
    expect(screen.queryByText(/Done and checked/)).toBeNull();
  });

  it('shows the observed receipt alongside the unconfirmed effect in Chinese', async () => {
    await changeAppLanguage('zh-CN');
    try {
      showReceipt({ ...receipt, evidence: [{ kind: 'text', summary: '回执 1' }] });
      expect(screen.getByText('操作效果待核对 · 2/2 步')).toBeVisible();
      expect(screen.getByText('只读 · 条件已满足')).toBeVisible();
      expect(screen.getByText('回执 1')).toBeVisible();
      expect(screen.queryByText(/结果不明|已完成并核实/)).toBeNull();
    } finally {
      await act(() => changeAppLanguage('en'));
    }
  });

  it('shows a verified result with the observed receipt and keeps the non-repeat guidance', () => {
    expect(
      showReceipt({ ...receipt, effect: 'verified', retry: 'never' }, [
        { ...press, effect: 'submit', summary: 'Submit with element 1.1' },
        wait,
      ]),
    ).toEqual({ own: false, actionIds: [] });
    expect(screen.getByText('Done and checked · 2/2 steps')).toBeVisible();
    expect(screen.getByText('Atd checked the expected result on the target.')).toBeVisible();
    expect(screen.getByText('Receipt 1')).toBeVisible();
    expect(screen.getByText('Atd won’t repeat this on its own.')).toBeVisible();
    expect(screen.queryByText(/unconfirmed|Result unknown/)).toBeNull();
  });

  it('preserves an earlier attempt as a refusal with no input sent', () => {
    expect(
      showReceipt({
        ...receipt,
        actionId: 'first-attempt',
        dispatch: 'not_dispatched',
        effect: 'none',
        completedSteps: 0,
        stoppedAt: 0,
        evidence: [],
        retry: 'safe',
        error: { code: 'targetInUse', message: 'Nothing was sent.' },
      }),
    ).toEqual({ own: false, actionIds: [] });
    expect(screen.getByText('Not carried out · 0/2 steps')).toBeVisible();
    expect(screen.queryByText(/Condition met/)).toBeNull();
  });

  it('keeps a partial outcome when a different wait succeeded but the postcondition did not hold', () => {
    expect(showReceipt({ ...receipt, effect: 'partial', retry: 'never' })).toEqual({
      own: true,
      actionIds: ['receipt'],
    });
    expect(screen.getByText('Result unconfirmed · 2/2 steps')).toBeVisible();
    expect(screen.getByText('Read only · Condition met')).toBeVisible();
  });

  it('keeps a timed-out wait separate from a condition that held', () => {
    showReceipt({
      ...receipt,
      effect: 'partial',
      completedSteps: 1,
      stoppedAt: 1,
      evidence: [],
      error: { code: 'timeout', message: 'The condition did not hold.' },
    });
    expect(screen.getByText('Result unconfirmed · 1/2 steps')).toBeVisible();
    expect(screen.getByText('Read only · Stopped here')).toBeVisible();
    expect(screen.queryByText(/Condition met/)).toBeNull();
  });

  it('shows a verified read-only postcondition as an observation', () => {
    showReceipt(
      {
        ...receipt,
        effect: 'verified',
        dispatch: 'not_dispatched',
        completedSteps: 1,
        retry: 'safe',
      },
      [wait],
    );
    expect(screen.getByText('Condition met · 1/1 step')).toBeVisible();
    expect(screen.getByText('Atd observed the expected state on the target.')).toBeVisible();
    expect(screen.queryByText(/Done and checked|Not carried out/)).toBeNull();
  });

  it('shows a successful wait as a step observation when the read-only postcondition did not hold', () => {
    const unmet = 'Postcondition not met after the steps: textAppears “Receipt approved”.';
    showReceipt(
      {
        ...receipt,
        effect: 'none',
        dispatch: 'not_dispatched',
        completedSteps: 1,
        retry: 'safe',
        evidence: [{ kind: 'text', summary: unmet }, ...receipt.evidence],
      },
      [wait],
    );
    expect(screen.getByText('Read only · 1/1 step')).toBeVisible();
    expect(screen.getByText('Read only · Condition met')).toBeVisible();
    expect(screen.getByText(unmet)).toBeVisible();
    expect(screen.queryByText('Condition met · 1/1 step')).toBeNull();
  });
});
