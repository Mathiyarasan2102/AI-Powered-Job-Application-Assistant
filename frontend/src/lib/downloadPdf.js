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
 * Required download filename: USER_NAME_ROLE_COMPANY_NAME.pdf
 * e.g. Mathiyarasan_P_Full_Stack_Developer_Intern_RX_SQUARE.pdf
 * Mirrors backend/utils/resumeData.js buildResumeFilename — blob
 * downloads ignore the server Content-Disposition, so the client
 * must set the name itself.
 */
export function buildResumeFilename(name, role, company) {
  const slug = (v) => String(v || '').trim().replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const parts = [name, role, company].map(slug).filter(Boolean);
  return parts.length > 0 ? `${parts.join('_')}.pdf` : 'Resume.pdf';
}

/**
 * Download the on-demand PDF for a history entry and trigger a save.
 * Pass a filename from buildResumeFilename; falls back to
 * resume-<id>.pdf only when the caller has no name/role/company.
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
