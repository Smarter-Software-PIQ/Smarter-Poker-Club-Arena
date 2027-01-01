/** The real TablePage at its real address, with only the database and sign-in swapped. */
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../../../../src/components/common/Toast';
import TablePage from '../../../../src/pages/TablePage';
import { TABLE } from './supabaseStub';

const query = new URLSearchParams(location.search).get('q') ?? '';
createRoot(document.getElementById('root')!).render(
  <MemoryRouter initialEntries={[`/table/${TABLE}${query}`]}>
    <ToastProvider>
      <Routes>
        <Route path="/table/:tableId" element={<TablePage />} />
        <Route path="*" element={<p data-testid="lobby">Lobby</p>} />
      </Routes>
    </ToastProvider>
  </MemoryRouter>
);
