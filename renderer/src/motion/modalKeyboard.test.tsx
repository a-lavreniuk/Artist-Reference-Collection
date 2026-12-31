import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import ConfirmModal from '../pages/settings/ConfirmModal';
import FilterPresetModal from '../components/layout/navbar-filters/FilterPresetModal';

const props = {
  title: 'Проверка', message: 'Продолжить?', confirmLabel: 'Продолжить',
  onConfirm: vi.fn(), onCancel: vi.fn()
};

it('only assigns Enter to an unambiguous non-destructive confirmation', () => {
  expect(renderToStaticMarkup(<ConfirmModal {...props} />)).toContain('data-modal-default');
  expect(renderToStaticMarkup(<ConfirmModal {...props} confirmVariant="danger" />)).not.toContain('data-modal-default');
  expect(renderToStaticMarkup(
    <ConfirmModal {...props} secondaryLabel="Другой вариант" onSecondary={vi.fn()} />
  )).not.toContain('data-modal-default');
});

it('pairs the preset name with one save action in both modes', () => {
  const common = { existingLowerNames: new Set<string>(), onSubmit: vi.fn(), onClose: vi.fn() };
  for (const modal of [
    <FilterPresetModal key="create" {...common} mode="create" />,
    <FilterPresetModal key="edit" {...common} mode="edit" initialName="A" onDelete={vi.fn()} />
  ]) {
    const html = renderToStaticMarkup(modal);
    expect(html.match(/data-modal-submit/g)).toHaveLength(1);
    expect(html.match(/data-modal-default/g)).toHaveLength(1);
  }
});
