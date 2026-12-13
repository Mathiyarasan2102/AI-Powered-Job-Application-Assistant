import api from '../api/axios';
import { toast } from './toast';

/**
 * Fetch a generated PDF as a blob object URL. Caller owns revocation
 * (Preview caches it in state keyed by pdfUrl).
 */
export async function fetchPdfBlobUrl(url) {
  const response = await api.get(url, { responseType: 'blob' });
  const blob = new Blob([response.data], { type: 'application/pdf' });
  return URL.createObjectURL(blob);
}

/**
 * Download the on-demand PDF for a history entry and trigger a save.
 * Filename defaults to resume-<id>.pdf; history entries no longer store
 * a server filename (PDFs render on demand).
 */
export async function downloadPdf(resumeId, filename) {
  try {
    const url = await fetchPdfBlobUrl(`/job/pdf/${resumeId}`);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename || `resume-${resumeId}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  } catch (err) {
    console.error('PDF download failed:', err);
    toast.error('Failed to download PDF');
  }
}
