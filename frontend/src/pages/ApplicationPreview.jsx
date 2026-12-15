import { useJobStore } from '../store/useJobStore';
import { useAuthStore } from '../store/useAuthStore';
import { Navigate, Link, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Download, Mail, Copy, CheckCircle, AlertTriangle, ArrowLeft, Share2, Sparkles, Plus, Check, Loader2 } from 'lucide-react';
import { useState, useEffect } from 'react';
import { fetchPdfBlobUrl, buildResumeFilename } from '../lib/downloadPdf';
import { toast } from '../lib/toast';

// Mobile resume preview: <iframe> PDFs render blank on mobile
// Safari/WebViews (no built-in PDF viewer), so below lg we render
// the resume data as HTML instead — same content, always visible,
// scrolls with the page. Desktop keeps the pixel-exact PDF iframe.
function MobileResumePreview({ resume, pdfBlobUrl }) {
  const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => String(x)).filter(Boolean);
  const skillEntries = Array.isArray(resume?.skills)
    ? [['Technical Skills', list(resume.skills)]]
    : resume?.skills && typeof resume.skills === 'object'
      ? Object.entries(resume.skills).map(([k, v]) => [k, list(v)]).filter(([, v]) => v.length)
      : resume?.skills ? [['Technical Skills', String(resume.skills).split(/[,;]/).map((s) => s.trim()).filter(Boolean)]] : [];
  const dates = (e) => [e?.startDate, e?.endDate].filter(Boolean).join(' – ');
  const section = 'text-[11px] font-mono uppercase tracking-widest text-primary mt-5 mb-2';
  const bullets = (desc) => list(desc).map((d, i) => (
    <li key={i} className="flex gap-2 text-sm text-white/85 leading-relaxed"><span className="text-primary mt-0.5">•</span><span>{d}</span></li>
  ));

  return (
    <div className="p-5">
      <h3 className="text-xl font-display font-bold text-white leading-tight">{resume?.name || 'Candidate'}</h3>
      {resume?.title && <p className="text-primary text-sm font-medium mt-0.5">{resume.title}</p>}
      <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 text-xs text-textMuted break-all">
        {resume?.email && <span>{resume.email}</span>}
        {resume?.phone && <span>{resume.phone}</span>}
        {resume?.location && <span>{resume.location}</span>}
        {resume?.github && <span>{resume.github}</span>}
        {resume?.linkedin && <span>{resume.linkedin}</span>}
        {resume?.portfolio && <span>{resume.portfolio}</span>}
      </div>

      {resume?.summary && (<><h4 className={section}>Summary</h4><p className="text-sm text-white/85 leading-relaxed">{resume.summary}</p></>)}

      {skillEntries.length > 0 && (<>
        <h4 className={section}>Skills</h4>
        <div className="space-y-1.5">
          {skillEntries.map(([cat, skills]) => (
            <p key={cat} className="text-sm text-white/85 leading-relaxed"><span className="text-white font-medium">{cat}: </span>{skills.join(', ')}</p>
          ))}
        </div>
      </>)}

      {list(resume?.experience).length > 0 && (<>
        <h4 className={section}>Experience</h4>
        <div className="space-y-4">
          {resume.experience.map((e, i) => (
            <div key={i}>
              <div className="flex items-baseline justify-between gap-2 flex-wrap">
                <span className="text-sm font-semibold text-white">{e.title}{e.company ? ` · ${e.company}` : ''}</span>
                <span className="text-xs text-textMuted">{dates(e)}</span>
              </div>
              {e.location && <p className="text-xs text-textMuted">{e.location}</p>}
              <ul className="mt-1 space-y-1">{bullets(e.description)}</ul>
            </div>
          ))}
        </div>
      </>)}

      {list(resume?.projects).length > 0 && (<>
        <h4 className={section}>Projects</h4>
        <div className="space-y-4">
          {resume.projects.map((p, i) => (
            <div key={i}>
              <p className="text-sm font-semibold text-white">{p.title}</p>
              {list(p.technologies).length > 0 && <p className="text-xs text-indigo-300 mt-0.5">{list(p.technologies).join(' · ')}</p>}
              <ul className="mt-1 space-y-1">{bullets(p.description)}</ul>
              {(p.github || p.demo || p.link) && (
                <p className="text-xs text-textMuted mt-1 break-all">{[p.github, p.demo, p.link].filter(Boolean).join('  ·  ')}</p>
              )}
            </div>
          ))}
        </div>
      </>)}

      {list(resume?.education).length > 0 && (<>
        <h4 className={section}>Education</h4>
        <div className="space-y-2">
          {resume.education.map((e, i) => (
            <p key={i} className="text-sm text-white/85 leading-relaxed">{e.degree}{e.institution ? ` — ${e.institution}` : ''}{e.year ? ` (${e.year})` : ''}{e.score ? ` · ${e.score}` : ''}</p>
          ))}
        </div>
      </>)}

      {list(resume?.certifications).length > 0 && (<>
        <h4 className={section}>Certifications</h4>
        <ul className="space-y-1">{bullets(resume.certifications)}</ul>
      </>)}

      {pdfBlobUrl && (
        <a href={pdfBlobUrl} target="_blank" rel="noreferrer" className="btn-primary w-full mt-6 text-sm">
          <Download className="w-4 h-4" /> Open PDF
        </a>
      )}
      <p className="text-[11px] text-textMuted text-center mt-2">Exact PDF layout in the downloaded file.</p>
    </div>
  );
}

// Phones/tablets: coarse-pointer (touch-first) or a mobile UA. iPads
// report a desktop UA since iPadOS 13, hence the pointer check.
function isMobileDevice() {
  return window.matchMedia?.('(pointer: coarse)').matches
    || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
}

export default function ApplicationPreview() {
  const { jobData, generatedResume, generatedEmail, generatedCoverLetter, pdfUrl, score, matchedKeywords, missingKeywords, fallbacksUsed, generatedOptions, generateApplication, loading } = useJobStore();
  const { user, updateProfile } = useAuthStore();
  const location = useLocation();
  const fromHistory = location.state?.from === '/history';

  // Fetch PDF blob when pdfUrl changes (fetchPdf defined below)
  useEffect(() => {
    fetchPdf();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfUrl]);
  
  const [copied, setCopied] = useState(false);
  const [copiedCover, setCopiedCover] = useState(false);
  const [addedKeywords, setAddedKeywords] = useState([]);
  const [addingKeyword, setAddingKeyword] = useState(null);
  const [pdfBlobUrl, setPdfBlobUrl] = useState(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [fetchedForUrl, setFetchedForUrl] = useState(null);

  const handleAddSkill = async (keyword) => {
    setAddingKeyword(keyword);
    try {
      const currentSkills = user?.skills || [];
      if (currentSkills.some(s => s.toLowerCase() === keyword.toLowerCase())) {
        toast.info(`"${keyword}" is already in your skills`);
        setAddedKeywords(prev => [...prev, keyword]);
        return;
      }
      await updateProfile({ skills: [...currentSkills, keyword] });
      setAddedKeywords(prev => [...prev, keyword]);
      toast.success(`Added "${keyword}" to your skills`);
    } catch {
      toast.error('Failed to add skill');
    } finally {
      setAddingKeyword(null);
    }
  };

  // Per-piece retry for partial failures and profile-fallback pieces.
  // generateApplication overwrites every piece field (null for pieces
  // not requested in this call), so snapshot all pieces + pdfUrl and
  // restore them around the retry — regenerating one document must
  // never lose the ones that already succeeded.
  const PIECE_META = {
    resume: { label: 'Resume', field: 'generatedResume', pick: (d) => d?.resumeData },
    email: { label: 'Cold email', field: 'generatedEmail', pick: (d) => d?.email },
    coverLetter: { label: 'Cover letter', field: 'generatedCoverLetter', pick: (d) => d?.coverLetter },
  };

  const handleRetryPiece = async (kind) => {
    const meta = PIECE_META[kind];
    if (!jobData?.job_title || loading || !meta) return;
    const snapshot = {
      generatedResume, generatedEmail, generatedCoverLetter, pdfUrl,
      fallbacksUsed: fallbacksUsed || [],
      generatedOptions,
    };
    const opts = { resume: false, email: false, coverLetter: false, [kind]: true };
    try {
      const data = await generateApplication(jobData, opts);
      const piece = meta.pick(data);
      const restored = { ...snapshot, generatedOptions: snapshot.generatedOptions || opts };
      if (piece) {
        restored[meta.field] = piece;
        restored.fallbacksUsed = (data.fallbacksUsed || []).includes(kind)
          ? [...new Set([...snapshot.fallbacksUsed, kind])]
          : snapshot.fallbacksUsed.filter(f => f !== kind);
        // Resume retry produces a fresh PDF; other retries must keep
        // the existing resume's pdfUrl/preview untouched.
        if (kind === 'resume') restored.pdfUrl = data.pdfUrl;
      }
      useJobStore.setState(restored);
      if (!piece) {
        toast.error(`${meta.label} generation failed again. Please try once more.`);
      } else if ((data.fallbacksUsed || []).includes(kind)) {
        toast.warning(`${meta.label} generated from your profile — AI unavailable right now.`);
      } else {
        toast.success(`${meta.label} generated`);
      }
    } catch (err) {
      useJobStore.setState(snapshot);
      useJobStore.setState({ generatedOptions: snapshot.generatedOptions });
      toast.error(err.response?.data?.message || err.message || `${meta.label} generation failed`);
    }
  };

  // Partial-failure card: never render a silent empty column for a
  // piece the user requested but did not get.
  const MissingPieceCard = ({ title, kind, detail }) => (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-display text-white">{title}</h2>
      </div>
      <div className="glass-panel overflow-hidden">
        <div className="p-8 text-center text-textMuted">
          <AlertTriangle className="w-8 h-8 mx-auto mb-3 text-amber-400" />
          <p className="font-medium text-white mb-1">{PIECE_META[kind].label} wasn't generated</p>
          <p className="text-sm mb-5">{detail}</p>
          {jobData?.job_title ? (
            <button onClick={() => handleRetryPiece(kind)} disabled={loading} className="btn-primary text-xs py-2.5 px-5 shadow-none disabled:opacity-50">
              {loading ? (<><Loader2 className="w-4 h-4 animate-spin" /> Generating...</>) : (<><Sparkles className="w-4 h-4" /> Generate {PIECE_META[kind].label.toLowerCase()}</>)}</button>
          ) : (
            <Link to="/job/new" className="btn-primary text-xs py-2.5 px-5 shadow-none inline-flex">
              Start a new application
            </Link>
          )}
        </div>
      </div>
    </motion.div>
  );

  // Label for pieces served by the deterministic profile fallback:
  // honest about provenance, one click to try the AI version.
  const FallbackNote = ({ kind }) => {
    if (!(fallbacksUsed || []).includes(kind)) return null;
    return (
      <div className="flex items-center gap-2 text-xs text-amber-400/90">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>AI unavailable — generated from your profile.</span>
        <button onClick={() => handleRetryPiece(kind)} disabled={loading || !jobData?.job_title} className="underline underline-offset-2 hover:text-amber-300 disabled:opacity-50">
          {loading ? 'Generating…' : 'Regenerate with AI'}
        </button>
      </div>
    );
  };

  const activeMissing = (missingKeywords || []).filter(kw => !addedKeywords.includes(kw));
  const activeMatched = [...(matchedKeywords || []), ...addedKeywords];

  if (!generatedResume && !generatedEmail && !generatedCoverLetter) {
    return <Navigate to="/job/new" />;
  }

  const handleCopy = () => {
    if (!generatedEmail) return;
    const fullEmail = `Subject: ${generatedEmail.subject}\n\n${generatedEmail.body}`;
    navigator.clipboard.writeText(fullEmail);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleCopyCover = () => {
    if (!generatedCoverLetter) return;
    navigator.clipboard.writeText(generatedCoverLetter);
    setCopiedCover(true);
    setTimeout(() => setCopiedCover(false), 2000);
  };

  const handleMail = () => {
    if (!generatedEmail) return;
    // The To: field is included only when an HR email was found in
    // the JD (text or screenshot) or typed manually — single/batch.
    const to = (jobData?.hrEmail || jobData?.hr_email || '').trim();
    const subject = generatedEmail.subject || '';
    const body = generatedEmail.body || '';

    if (isMobileDevice()) {
      // Mobile: always hand off to the OS mail handler via mailto: —
      // the system opens the Gmail app when it is installed/default,
      // otherwise the platform mail app / account chooser. (Browsers
      // cannot query installed apps; mailto is the OS-level check.)
      // Anchor click, not window.open: popup blockers spare it and
      // the OS app switch happens from a real navigation.
      const parts = [];
      if (subject) parts.push(`subject=${encodeURIComponent(subject)}`);
      if (body) parts.push(`body=${encodeURIComponent(body)}`);
      const link = document.createElement('a');
      link.href = `mailto:${encodeURIComponent(to)}${parts.length ? `?${parts.join('&')}` : ''}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      return;
    }

    // Desktop: no reliable mail-app handoff (mailto often dead-ends
    // with no handler configured), so open Gmail compose in the
    // browser, in a new tab so this page stays put.
    const params = new URLSearchParams({
      fs: '1',
      tf: 'cm',
      source: 'mailto',
      su: subject,
      body,
    });
    if (to) params.set('to', to);
    const gmailUrl = `https://mail.google.com/mail/u/0/?${params.toString()}`;
    window.open(gmailUrl, '_blank', 'noopener,noreferrer');
  };

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Application for ${generatedResume?.name || user?.name || 'Candidate'}`,
          text: generatedEmail ? `Subject: ${generatedEmail.subject}\n\n${generatedEmail.body}` : generatedCoverLetter ? `Cover Letter:\n\n${generatedCoverLetter}` : 'Application materials attached.',
        });
      } catch {
        // User cancelled
      }
    } else {
      if (generatedEmail) handleCopy();
      toast.info('Content copied to clipboard (share not supported)');
    }
  };

  const fetchPdf = async () => {
    // Key the cached blob to the pdfUrl it was fetched for: a new
    // generation must not keep showing the previous job's PDF.
    if (!pdfUrl || fetchedForUrl === pdfUrl) return;
    setFetchedForUrl(pdfUrl);
    setPdfBlobUrl(null);
    setPdfLoading(true);
    try {
      const url = await fetchPdfBlobUrl(pdfUrl);
      setPdfBlobUrl(url);
    } catch (err) {
      console.error('PDF fetch failed:', err);
      setFetchedForUrl(null);
      toast.error('Failed to load PDF');
    } finally {
      setPdfLoading(false);
    }
  };

  const getScoreLabel = () => {
    if (score >= 80) return 'Excellent';
    if (score >= 60) return 'Good';
    if (score >= 40) return 'Fair';
    return 'Needs Work';
  };

  return (
    <div className="py-8 max-w-7xl mx-auto space-y-6 mt-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <motion.div initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }}>
          <Link to={fromHistory ? "/history" : "/job/new"} className="flex items-center gap-2 text-textMuted hover:text-white mb-3 transition-colors text-sm">
            <ArrowLeft className="w-4 h-4" /> {fromHistory ? "Back to History" : "New Application"}
          </Link>
          <h1 className="text-3xl font-display font-bold text-white mb-1">Your application is ready</h1>
          <p className="text-textMuted">Tailored for this role. Download, copy, and apply.</p>
        </motion.div>
        
        {/* Score Card */}
        <motion.div 
          initial={{ opacity: 0, scale: 0.9 }} 
          animate={{ opacity: 1, scale: 1 }} 
          className="flex items-center gap-4 glass-panel px-6 py-4"
        >
          <div className="relative w-16 h-16">
            <svg className="w-16 h-16 -rotate-90" viewBox="0 0 36 36">
              <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="3" />
              <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="url(#scoreGrad)" strokeWidth="3" strokeDasharray={`${score}, 100`} strokeLinecap="round" />
              <defs>
                <linearGradient id="scoreGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                  {score >= 80 ? <><stop offset="0%" stopColor="#00E5FF" /><stop offset="100%" stopColor="#D4FF00" /></> :
                   score >= 50 ? <><stop offset="0%" stopColor="#F59E0B" /><stop offset="100%" stopColor="#FBBF24" /></> :
                   <><stop offset="0%" stopColor="#EF4444" /><stop offset="100%" stopColor="#F87171" /></>}
                </linearGradient>
              </defs>
            </svg>
            <span className="absolute inset-0 flex items-center justify-center text-base font-bold text-white">{score}%</span>
          </div>
          <div>
            <div className="text-sm font-medium text-white">{getScoreLabel()}</div>
            <div className="text-xs text-textMuted">Match score</div>
          </div>
        </motion.div>
      </div>

      {/* Keyword Status */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {activeMatched.length > 0 && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="glass-panel p-4">
            <div className="flex items-center gap-2 mb-3">
              <Sparkles className="w-4 h-4 text-emerald-400" />
              <h4 className="text-sm font-medium text-emerald-400">Matched keywords ({activeMatched.length})</h4>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <AnimatePresence>
                {activeMatched.map((kw) => (
                  <motion.span
                    key={kw}
                    initial={addedKeywords.includes(kw) ? { scale: 0, opacity: 0 } : false}
                    animate={{ scale: 1, opacity: 1 }}
                    className="badge-emerald text-[10px]"
                  >
                    {addedKeywords.includes(kw) && <CheckCircle className="w-3 h-3 mr-0.5" />}
                    {kw}
                  </motion.span>
                ))}
              </AnimatePresence>
            </div>
          </motion.div>
        )}

        {activeMissing.length > 0 && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="glass-panel p-4">
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              <h4 className="text-sm font-medium text-amber-400">Missing keywords ({activeMissing.length})</h4>
              <span className="text-[10px] text-amber-400/60 ml-auto">Click to add to your profile</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <AnimatePresence>
                {activeMissing.map((kw) => (
                  <motion.button
                    key={kw}
                    exit={{ scale: 0, opacity: 0 }}
                    layout
                    onClick={() => handleAddSkill(kw)}
                    disabled={addingKeyword === kw}
                    className="badge-amber text-[10px] cursor-pointer hover:bg-amber-500/30 hover:border-amber-400/50 transition-all group flex items-center gap-1"
                  >
                    <Plus className={`w-3 h-3 group-hover:rotate-90 transition-transform ${addingKeyword === kw ? 'animate-spin' : ''}`} />
                    {kw}
                  </motion.button>
                ))}
              </AnimatePresence>
            </div>
          </motion.div>
        )}
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        
        {/* Resume Column */}
        {generatedResume ? (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }} className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-2xl font-display text-white">Your resume</h2>
              <div className="flex gap-2">
                {pdfUrl && (
                  <a href={pdfBlobUrl || undefined} download={buildResumeFilename(generatedResume?.name || user?.name, jobData?.job_title, jobData?.company_name)} target="_blank" rel="noreferrer" className="btn-primary text-xs py-2 px-4 shadow-none" onClick={fetchPdf}>
                    {pdfLoading ? 'Loading...' : (<><Download className="w-4 h-4" /> PDF</>)}
                  </a>
                )}
              </div>
            </div>
            
            <FallbackNote kind="resume" />
            <div className="glass-panel overflow-hidden">
              {pdfUrl ? (
                // Device-detected, not breakpoint-detected: desktop-mode
                // viewports and oversized phones can exceed CSS lg width
                // while still running a mobile browser that renders
                // iframe PDFs blank. Touch-first devices get HTML.
                isMobileDevice() ? (
                  <MobileResumePreview resume={generatedResume} pdfBlobUrl={pdfBlobUrl} />
                ) : (
                  <iframe src={pdfBlobUrl} className="w-full h-[700px] rounded-lg border-none" title="PDF Preview" />
                )
              ) : (
                <div className="p-8 text-center text-textMuted">
                  <AlertTriangle className="w-8 h-8 mx-auto mb-3 text-amber-400" />
                  <p className="font-medium text-white mb-1">PDF Generation In Progress</p>
                  <p className="text-sm mb-4">The PDF is being generated. If this persists, try regenerating the application.</p>
                  <details className="text-left">
                    <summary className="text-xs text-indigo-400 cursor-pointer hover:text-indigo-300">View raw resume data</summary>
                    <pre className="mt-3 text-[10px] font-mono text-emerald-300 bg-black/50 p-4 rounded-lg overflow-auto max-h-[400px]">{JSON.stringify(generatedResume, null, 2)}</pre>
                  </details>
                </div>
              )}
            </div>
          </motion.div>
        ) : (
          /* Partial failure: never render a silent empty column —
             show what happened and offer an in-place retry. */
          <MissingPieceCard
            title="Your resume"
            kind="resume"
            detail="Resume generation failed or timed out, but your other documents are ready. Generate it again — they will stay unchanged."
          />
        )}

        {/* Right Column: Email & Cover Letter */}
        <div className="space-y-8">
          {generatedEmail && (
            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-2xl font-display text-white">Cold email</h2>
                <div className="flex gap-1">
                  <button onClick={handleCopy} className="p-2 text-textMuted hover:text-white transition-colors rounded-lg hover:bg-white/5" title="Copy Email">
                    {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                  </button>
                  <button onClick={handleShare} className="p-2 text-textMuted hover:text-white transition-colors rounded-lg hover:bg-white/5" title="Share Email">
                    <Share2 className="w-4 h-4" />
                  </button>
                  <button onClick={handleMail} className="p-2 text-indigo-400 hover:text-indigo-300 transition-colors rounded-lg hover:bg-indigo-500/10" title="Send email (app on mobile, Gmail in browser on desktop)">
                    <Mail className="w-4 h-4" />
                  </button>
                </div>
              </div>
              
              <FallbackNote kind="email" />
              <div className="glass-panel p-6 space-y-5">
                <div>
                  <label className="text-xs text-textMuted uppercase font-bold tracking-wider">Subject</label>
                  <div className="bg-black/30 p-3 rounded-lg border border-white/5 text-white mt-1.5 text-sm">
                    {generatedEmail.subject}
                  </div>
                </div>
                
                <div>
                  <label className="text-xs text-textMuted uppercase font-bold tracking-wider">Message</label>
                  <div className="bg-black/30 p-4 rounded-lg border border-white/5 text-white mt-1.5 whitespace-pre-wrap font-sans leading-relaxed text-sm min-h-[150px]">
                    {generatedEmail.body}
                  </div>
                </div>
              </div>
            </motion.div>
          )}

          {!generatedEmail && generatedOptions?.email && (
            <MissingPieceCard
              title="Cold email"
              kind="email"
              detail="Cold email generation failed or timed out, but your other documents are ready. Generate it again — they will stay unchanged."
            />
          )}

          {generatedCoverLetter && (
            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-2xl font-display text-white">Cover letter</h2>
                <button onClick={handleCopyCover} className="p-2 text-textMuted hover:text-white transition-colors rounded-lg hover:bg-white/5" title="Copy Cover Letter">
                  {copiedCover ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>

              <FallbackNote kind="coverLetter" />
              <div className="glass-panel p-6">
                <div className="bg-black/30 p-4 rounded-lg border border-white/5 text-white whitespace-pre-wrap font-sans leading-relaxed text-sm min-h-[250px]">
                  {generatedCoverLetter}
                </div>
              </div>
            </motion.div>
          )}

          {!generatedCoverLetter && generatedOptions?.coverLetter && (
            <MissingPieceCard
              title="Cover letter"
              kind="coverLetter"
              detail="Cover letter generation failed or timed out, but your other documents are ready. Generate it again — they will stay unchanged."
            />
          )}

          {/* Quick Tips */}
          <div className="glass-panel p-5 border-l-4 border-indigo-500">
            <h3 className="text-sm font-medium text-white mb-2">💡 Quick tips</h3>
            <ul className="text-xs text-textMuted space-y-1.5">
              <li>• Add the hiring manager's name to the email if you can find it</li>
              <li>• Attach your PDF resume when you send the email</li>
              <li>• Follow up after 5–7 business days if you don't hear back</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
