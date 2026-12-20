import type { CandidateProfile, QuestionDefinition, QuestionOption } from './types.js';

export interface ResolutionOutput {
  answers: Record<string, string | number>;
  unresolvedRequired: QuestionDefinition[];
  requiresUserAction: boolean;
  warnings: string[];
}

/**
 * Universal Question and Field Resolver for Direct ATS API Submissions.
 * Intelligently maps candidate profile data, work history, answers bank,
 * and standard legal/EEO declarations into ATS form answers.
 *
 * CRITICAL SAFETY RULE: Never blindly guess or default unknown mandatory questions
 * regarding non-competes, legal agreements, criminal history, or custom questionnaires.
 * Unresolved mandatory questions trigger `requiresUserAction = true`.
 */
export class QuestionResolver {
  /**
   * Resolves answers with strict validation of mandatory questions.
   */
  static resolveAllDetailed(
    questions: QuestionDefinition[],
    candidate: CandidateProfile,
    jobCountry?: string | null,
  ): ResolutionOutput {
    const answers: Record<string, string | number> = {};
    const unresolvedRequired: QuestionDefinition[] = [];
    const warnings: string[] = [];

    for (const q of questions) {
      // Provider fields within one question can be alternatives (file OR text).
      // A resume can satisfy only a resume upload, never a transcript or cover letter.
      const documentAlternatives = /\bresume\b|curriculum vitae|\bcv\b|cover[ _-]*(?:ing[ _-]*)?letter/i.test(q.label)
        && q.fields.some((field) => field.type === 'input_file');
      let resolvedFields = 0;
      for (const field of q.fields) {
        if (field.type === 'input_file') {
          const identity = `${q.label} ${field.name}`;
          if (/cover[ _-]*(?:ing[ _-]*)?letter/i.test(identity)) {
            if (candidate.coverLetter?.buffer?.byteLength) resolvedFields++;
          } else if (/\bresume\b|curriculum vitae|\bcv\b/i.test(identity.replace(/_/g, ' '))) {
            if (candidate.resume?.buffer?.byteLength) resolvedFields++;
          }
          continue;
        }
        const resolved = /cover[ _-]*(?:ing[ _-]*)?letter/i.test(q.label)
          ? candidate.coverLetter?.text
          : this.resolveField(q, field.name, field.type, field.values, candidate, jobCountry);
        const missingOptions = /select|radio|checkbox/i.test(field.type) && !field.values?.length;
        const valid = !missingOptions && resolved !== undefined && resolved !== null && String(resolved).trim() !== ''
          && (!field.values?.length || field.values.some((option) => option.value === resolved));
        if (valid) {
          answers[field.name] = resolved!;
          resolvedFields++;
        }
      }
      const satisfied = resolvedFields > 0 && (documentAlternatives || resolvedFields === q.fields.length);
      if (q.required && !satisfied) {
        unresolvedRequired.push(q);
        warnings.push(`Mandatory question "${q.label}" cannot be resolved from verified candidate information`);
      }
    }

    return {
      answers,
      unresolvedRequired,
      requiresUserAction: unresolvedRequired.length > 0,
      warnings,
    };
  }

  /**
   * Resolves answers for all questions in a given schema (backward-compatible).
   */
  static resolveAll(
    questions: QuestionDefinition[],
    candidate: CandidateProfile,
    jobCountry?: string | null,
  ): Record<string, string | number> {
    return this.resolveAllDetailed(questions, candidate, jobCountry).answers;
  }

  /**
   * Resolves a single field value.
   */
  static resolveField(
    question: QuestionDefinition,
    fieldName: string,
    fieldType: string,
    options: QuestionOption[] | undefined,
    candidate: CandidateProfile,
    jobCountry?: string | null,
  ): string | number | undefined {
    const label = (question.label || fieldName).toLowerCase();

    // These answers are personal/legal attestations. They must never be
    // guessed from defaults, a generic profile, or another question's answer.
    // Explicit decline-to-disclose remains available for voluntary EEO fields.
    const eeo = this.matches(label, ['gender', 'sex', 'race', 'ethnicity', 'veteran', 'disability', 'handicapped']);
    if (eeo) {
      const decline = options?.find((o) => /decline|prefer not|wish not|not to disclose|do not want to answer|not specified/i.test(o.label));
      if (decline && question.required === false) return decline.value;
      return undefined;
    }
    if (this.matches(label, ['authorized to work', 'legal authorization', 'legally authorized', 'work authorization', 'eligible to work'])) {
      const country = (jobCountry || '').toLowerCase();
      const authorizedCountries = candidate.authorization?.authorizedCountries?.map((c) => c.toLowerCase()) ?? [];
      if (!country || !authorizedCountries.includes(country)) return undefined;
      return this.matchOption(options, 'Yes', ['yes', 'authorized', 'true']);
    }
    if (this.matches(label, ['require sponsorship', 'require visa', 'need sponsorship', 'sponsorship for employment', 'future require sponsorship'])) {
      const needs = candidate.authorization?.needsSponsorship;
      if (needs === undefined) return undefined;
      return this.matchOption(options, needs ? 'Yes' : 'No', needs ? ['yes'] : ['no', 'will not require']);
    }
    if (/criminal|conviction|non.?compete|background check|drug test|consent|certif|attest|declar|signature|legally bound/i.test(label)) {
      return undefined;
    }

    // 1. Core Profile Identity
    if (this.matches(label, ['first name', 'given name', 'fname'])) {
      return candidate.personal.firstName;
    }
    if (this.matches(label, ['last name', 'surname', 'family name', 'lname'])) {
      return candidate.personal.lastName;
    }
    if (this.matches(label, ['full name', 'candidate name', 'applicant name']) && !this.matches(label, ['preferred', 'former'])) {
      return candidate.personal.fullName;
    }
    if (this.matches(label, ['preferred name', 'nickname'])) {
      return candidate.personal.firstName;
    }
    if (this.matches(label, ['email', 'email address'])) {
      return candidate.personal.email;
    }
    if (this.matches(label, ['phone', 'mobile', 'telephone', 'cell', 'contact number'])) {
      return candidate.personal.phone;
    }

    // 4. Location & Address
    if (this.matches(label, ['address line 1', 'street address', 'address'])) {
      return candidate.personal.address || undefined;
    }
    if (this.matches(label, ['city', 'municipality'])) {
      return candidate.personal.city || '';
    }
    if (this.matches(label, ['state', 'province', 'region']) && !label.includes('united states') && !label.includes('please state')) {
      return candidate.personal.state || '';
    }
    if (this.matches(label, ['postal code', 'zip code', 'zipcode', 'pincode'])) {
      return candidate.personal.postalCode || '';
    }
    if (this.matches(label, ['country of residence', 'current country', 'country'])) {
      const country = candidate.personal.country;
      if (!country) return undefined;
      return this.matchOption(options, country) ?? country;
    }

    // 5. URLs & Social
    if (this.matches(label, ['linkedin', 'linkedin profile', 'linkedin url'])) {
      return candidate.personal.linkedin || '';
    }
    if (this.matches(label, ['github', 'github profile', 'github url'])) {
      return candidate.personal.github || '';
    }
    if (this.matches(label, ['portfolio', 'website', 'personal site', 'personal website', 'blog'])) {
      return candidate.personal.website || candidate.personal.github || '';
    }

    // 6. Employment & Notice Period
    if (this.matches(label, ['current company', 'current employer', 'present employer', 'organization'])) {
      return candidate.work?.currentEmployer;
    }
    if (this.matches(label, ['current title', 'current job title', 'current position'])) {
      return candidate.work?.currentTitle;
    }
    if (this.matches(label, ['notice period', 'availability', 'how soon can you start', 'start date'])) {
      const notice = candidate.work?.noticePeriod;
      if (!notice) return undefined;
      return options?.length ? this.matchOption(options, notice) : notice;
    }
    if (this.matches(label, ['years of experience', 'total experience', 'overall experience'])) {
      const yoe = candidate.work?.yearsOfExperience;
      if (yoe === undefined) return undefined;
      return options?.length ? this.matchOption(options, String(yoe), [`${yoe}+`]) : yoe;
    }
    if (this.matches(label, ['current compensation', 'current ctc', 'current salary'])) {
      return candidate.work?.currentSalary;
    }
    if (this.matches(label, ['salary expectation', 'desired salary', 'expected compensation', 'expected ctc'])) {
      return candidate.work?.expectedSalary;
    }

    // 7. Relocation & Background Attestations
    if (this.matches(label, ['willing to relocate', 'relocate', 'relocation'])) {
      if (candidate.answersBank?.['relocation']) {
        return candidate.answersBank['relocation'];
      }
      return undefined;
    }

    // 8. Exact answer-bank lookup (broader intent matching requires scoped memory)
    if (candidate.answersBank) {
      for (const [key, val] of Object.entries(candidate.answersBank)) {
        if (label.trim() === key.toLowerCase().trim()) {
          if (options?.length) {
            return this.matchOption(options, val) ?? val;
          }
          return val;
        }
      }
    }

    // 9. Free-text Summary / Tell us about yourself
    if (this.matches(label, ['about you', 'cover letter', 'summary', 'introduce yourself', 'why are you interested', 'why this role'])) {
      return candidate.personal.summary || candidate.personal.about;
    }

    return undefined;
  }

  /**
   * Matches string against a list of search tokens using word boundary matching.
   */
  private static matches(text: string, tokens: string[]): boolean {
    return tokens.some((t) => {
      const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(text);
    });
  }

  /**
   * Matches a target string against available select options.
   */
  static matchOption(
    options: QuestionOption[] | undefined,
    preferred: string,
    fallbackSubstrings: string[] = [],
  ): string | number | undefined {
    if (!options || options.length === 0) return preferred;

    const normPref = preferred.toLowerCase().trim();

    // Exact label match
    const exact = options.find((o) => o.label.toLowerCase().trim() === normPref);
    if (exact) return exact.value;

    // Exact provider value, or a whole-word label match. Never let "No" match
    // "Not authorized" or choose an unrelated fallback when the fact is absent.
    const byValue = options.find((o) => String(o.value).toLowerCase().trim() === normPref);
    if (byValue) return byValue.value;
    const tokens = [normPref, ...fallbackSubstrings.map((t) => t.toLowerCase().trim())];
    const matches = options.filter((o) => tokens.some((token) => {
      const label = o.label.toLowerCase().trim();
      if (token === 'yes' || token === 'no') return label === token || label.startsWith(`${token},`) || label.startsWith(`${token} `);
      return label === token;
    }));
    if (matches.length === 1) return matches[0].value;

    return undefined;
  }

  /**
   * Compatibility hook: unknown required choices must be returned to the applicant.
   */
  static pickSafeOptionDefault(_questionLabel: string, _options: QuestionOption[]): undefined {
    // No factual or legal answer is safe merely because it appears first.
    return undefined;
  }
}
