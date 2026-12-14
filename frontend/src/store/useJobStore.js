import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import api from '../api/axios';

export const useJobStore = create(
  persist(
    (set) => ({
      jobData: null,
      generatedResume: null,
      generatedEmail: null,
      generatedCoverLetter: null,
      pdfUrl: null,
      score: null,
      matchedKeywords: [],
      missingKeywords: [],
      // Which requested pieces were served by deterministic profile
      // fallbacks (AI unavailable) + what the user actually asked for.
      // Preview uses both: fallback pieces get a "regenerate with AI"
      // affordance, missing pieces only show a retry card when the
      // user requested them (cover letter is optional by default).
      fallbacksUsed: [],
      generatedOptions: null,
      history: [],
      loading: false,
      historyLoading: false,

      parseJob: async (formData) => {
        set({ loading: true });
        try {
          const { data } = await api.post('/job/parse-job', formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
          });
          set({ jobData: data.jobData, loading: false });
          return data.jobData;
        } catch (error) {
          set({ loading: false });
          throw error;
        }
      },

      generateApplication: async (jobData, options = {}) => {
        set({ loading: true });
        try {
          const { data } = await api.post('/job/generate-application', { jobData, options });
          set({
            // Persist the job being generated so preview (mail To:,
            // PDF filename) reflects THIS job — batch flows never
            // went through parseJob, so jobData was stale/null there.
            jobData,
            generatedResume: data.resumeData,
            generatedEmail: data.email,
            generatedCoverLetter: data.coverLetter,
            pdfUrl: data.pdfUrl,
            score: data.score,
            matchedKeywords: data.matchedKeywords || [],
            missingKeywords: data.missingKws || [],
            fallbacksUsed: data.fallbacksUsed || [],
            generatedOptions: options,
            loading: false 
          });
          return data;
        } catch (error) {
          set({ loading: false });
          throw error;
        }
      },

      batchMatch: async (formData) => {
        set({ loading: true });
        try {
          const { data } = await api.post('/job/batch-match', formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
          });
          set({ loading: false });
          return data;
        } catch (error) {
          set({ loading: false });
          throw error;
        }
      },


      fetchHistory: async () => {
        set({ historyLoading: true });
        try {
          const { data } = await api.get('/job/history');
          set({ history: data.resumes || [], historyLoading: false });
        } catch (error) {
          set({ historyLoading: false });
          throw error;
        }
      },

      deleteResume: async (id) => {
        await api.delete(`/job/resume/${id}`);
        set(state => ({
          history: state.history.filter(r => r._id !== id)
        }));
      },

      loadFromHistory: (resume) => {
        set({
          jobData: {
            job_title: resume.jobTitle || '',
            company_name: resume.companyName || '',
            skills_required: resume.matchedKeywords || [],
            hrEmail: resume.hrEmail || ''
          },
          generatedResume: resume.contentJson,
          generatedEmail: resume.emailSubject ? { subject: resume.emailSubject, body: resume.emailDraft } : null,
          generatedCoverLetter: resume.coverLetterDraft || null,
          // PDFs are generated on demand by the authenticated backend route.
          pdfUrl: resume.contentJson ? `/job/pdf/${resume._id}` : null,
          score: resume.keywordScore,
          matchedKeywords: resume.matchedKeywords || [],
          missingKeywords: resume.missingKeywords || [],
          fallbacksUsed: [],
          generatedOptions: {
            resume: Boolean(resume.contentJson),
            email: Boolean(resume.emailDraft),
            coverLetter: Boolean(resume.coverLetterDraft),
          },
        });
      },

    }),
    {
      name: 'job-storage',
      partialize: (state) => ({
        jobData: state.jobData,
        generatedResume: state.generatedResume,
        generatedEmail: state.generatedEmail,
        generatedCoverLetter: state.generatedCoverLetter,
        pdfUrl: state.pdfUrl,
        score: state.score,
        matchedKeywords: state.matchedKeywords,
        missingKeywords: state.missingKeywords,
        fallbacksUsed: state.fallbacksUsed,
        generatedOptions: state.generatedOptions
      })
    }
  )
);
