import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { IndexerField } from '@brigarr/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SchemaForm } from '../../src/web/components/SchemaForm';

const fields: IndexerField[] = [
  { name: 'baseUrl', label: 'URL', type: 'text', value: 'https://x', advanced: false },
  { name: 'apiKey', label: 'API Key', type: 'password', value: { set: true }, advanced: false },
  { name: 'limit', label: 'Query limit', type: 'number', value: 100, advanced: true },
  { name: 'unit', label: 'Limits unit', type: 'select', value: 0, advanced: false, options: [{ value: 0, label: 'Day' }, { value: 1, label: 'Hour' }] },
  { name: 'rss', label: 'Use RSS', type: 'checkbox', value: true, advanced: false },
  { name: 'captcha', label: 'Captcha', type: 'other', value: null, advanced: false },
];
afterEach(cleanup);

describe('SchemaForm', () => {
  it('renders each field type; advanced and other fields only in Advanced', () => {
    render(<SchemaForm fields={fields} values={{}} onChange={() => {}} advanced={false} />);
    expect((screen.getByLabelText('URL') as HTMLInputElement).value).toBe('https://x');
    expect((screen.getByLabelText('Limits unit') as HTMLSelectElement).value).toBe('0');
    expect((screen.getByLabelText('Use RSS') as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByLabelText('Query limit')).toBeNull();
    expect(screen.queryByLabelText('Captcha')).toBeNull();
    cleanup();
    render(<SchemaForm fields={fields} values={{}} onChange={() => {}} advanced />);
    expect((screen.getByLabelText('Query limit') as HTMLInputElement).value).toBe('100');
    expect((screen.getByLabelText('Captcha') as HTMLInputElement).type).toBe('text');
  });

  it('password shows the placeholder and reports typed values with their type', () => {
    const onChange = vi.fn();
    render(<SchemaForm fields={fields} values={{}} onChange={onChange} advanced />);
    expect((screen.getByLabelText('API Key') as HTMLInputElement).placeholder).toBe('Set ✓ — type a new one to replace it');
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'k' } });
    expect(onChange).toHaveBeenLastCalledWith({ apiKey: 'k' });
    fireEvent.change(screen.getByLabelText('Query limit'), { target: { value: '50' } });
    expect(onChange).toHaveBeenLastCalledWith({ limit: 50 });
    fireEvent.change(screen.getByLabelText('Limits unit'), { target: { value: '1' } });
    expect(onChange).toHaveBeenLastCalledWith({ unit: 1 });
    fireEvent.click(screen.getByLabelText('Use RSS'));
    expect(onChange).toHaveBeenLastCalledWith({ rss: false });
  });

  it('clearing a typed password goes back to "keep the stored one"', () => {
    const onChange = vi.fn();
    render(<SchemaForm fields={fields} values={{ apiKey: 'k' }} onChange={onChange} advanced />);
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith({});
  });
});
