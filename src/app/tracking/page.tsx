'use client';

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { STATUS_LABELS, STATUS_COLORS, type ParcelStatusType } from '@/lib/constants/statuses';
import { formatDateTime } from '@/lib/utils/format';
// ТЗ docx 10.12.26 (Різне, п.3): для Клієнта — статуси без напрямку («В дорозі», «Доставлено»).
import { clientStatusLabel } from '@/lib/parcels/status-label';
import { NoteText } from '@/components/shared/note-text';
import { NpTrackingLink } from '@/components/shared/np-tracking-link';

interface TrackingResult {
  internalNumber: string;
  /** ТЗ docx 07.10.26: ІТН (X-XX-XXXXXX-X). */
  itn?: string;
  npTtn: string | null;
  status: ParcelStatusType;
  direction: string;
  /** ТЗ docx 09.10.26: напрямок з конкретною країною. */
  routeLabel?: string;
  totalPlacesCount: number;
  createdAt: string;
  /** ТЗ docx 04.10.26: «Створена клієнтом/водієм/…». */
  createdSource?: string | null;
  createdByRole?: string | null;
  /** ТЗ docx 03.11.26 (п.5): країна рейсу для підпису статусу. */
  tripCountry?: string | null;
  destCountry?: string | null;
  receiverCity: string | null;
  statusHistory: {
    status: ParcelStatusType;
    changedAt: string;
    notes: string | null;
  }[];
}

export default function TrackingPage() {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<TrackingResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(false);

  // Auto-search from URL param (when opened from QR code)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('q');
    if (q) {
      setQuery(q);
      doSearch(q);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function doSearch(q: string) {
    setLoading(true);
    setError('');
    setResult(null);
    setSearched(true);

    const res = await fetch(`/api/tracking?q=${encodeURIComponent(q)}`);
    if (res.ok) {
      setResult(await res.json());
    } else {
      const data = await res.json();
      setError(data.error || 'Посилку не знайдено');
    }
    setLoading(false);
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    doSearch(query.trim());
  }

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col items-center px-4 pt-12">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          {/* ТЗ docx 21.09.26 (п.1): єдина назва сервісу на всіх клієнтських сторінках. */}
          <h1 className="text-3xl font-extrabold brand-wordmark mb-2">ПОСИЛОЧКА</h1>
          <p className="text-gray-500">Відстеження посилки</p>
        </div>

        <form onSubmit={handleSearch} className="flex gap-2 mb-6">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ІТН (напр. 1-31-000014-4) або номер посилки"
            className="text-base"
            autoFocus
          />
          <Button type="submit" disabled={loading}>
            {loading ? '...' : 'Знайти'}
          </Button>
        </form>

        {error && searched && (
          <div className="text-center text-gray-500 py-8">{error}</div>
        )}

        {result && (
          <Card>
            <CardHeader className="py-3 px-4">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base font-mono">{/* ТЗ docx 12.10.26: /api/tracking уже віддає номер без старого порядкового
                    і з номером у поїздці — повторно не форматуємо (інакше «028» зріжеться). */}
                {result.internalNumber}</CardTitle>
                <Badge className={STATUS_COLORS[result.status]}>
                  {clientStatusLabel(result.status, { tripCountry: result.tripCountry, destCountry: result.destCountry, direction: result.direction, createdSource: result.createdSource, createdByRole: result.createdByRole })}
                </Badge>
              </div>
              {/* ТЗ docx 07.10.26: ІТН — X-XX-XXXXXX-X. */}
              {result.itn && (
                <div className="text-sm font-mono text-gray-700 mt-1">ІТН {result.itn}</div>
              )}
              <div className="text-xs text-gray-400 mt-1">
                {result.routeLabel || (result.direction === 'eu_to_ua' ? 'Європа → Україна' : 'Україна → Європа')}
                {result.receiverCity && ` | ${result.receiverCity}`}
                {' | '}{result.totalPlacesCount} {result.totalPlacesCount === 1 ? 'місце' : 'місць'}
              </div>
              {result.npTtn && (
                <div className="mt-2 bg-orange-50 border border-orange-200 rounded px-3 py-1.5 text-sm font-medium text-orange-800">
                  <div>ТТН Нової Пошти: {result.npTtn}</div>
                  {/* ТЗ docx 23.12.26 (п.5): далі посилку відстежують на сайті Нової пошти. */}
                  <NpTrackingLink ttn={result.npTtn} />
                </div>
              )}
            </CardHeader>
            <CardContent className="px-4 pb-4 pt-0">
              <div className="space-y-3">
                {result.statusHistory.map((h, i) => (
                  <div key={i} className="flex gap-3">
                    <div className="flex flex-col items-center">
                      <div className={`w-3 h-3 rounded-full ${i === 0 ? 'bg-blue-500' : 'bg-gray-300'}`} />
                      {i < result.statusHistory.length - 1 && (
                        <div className="w-0.5 flex-1 bg-gray-200 mt-1" />
                      )}
                    </div>
                    <div className="pb-2">
                      <div className="text-sm font-medium">
                        {clientStatusLabel(h.status, { tripCountry: result.tripCountry, destCountry: result.destCountry, direction: result.direction, createdSource: result.createdSource, createdByRole: result.createdByRole })}
                      </div>
                      <div className="text-xs text-gray-400">{formatDateTime(h.changedAt)}</div>
                      {h.notes && <div className="text-xs text-gray-500"><NoteText text={h.notes} /></div>}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
