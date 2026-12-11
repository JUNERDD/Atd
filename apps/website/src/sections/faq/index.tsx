import { ArrowRight, ChevronDown } from 'lucide-react';
import { Link } from 'react-router';
import { faq } from '../../content/faq';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { Section } from '../../ui/section';
import './faq.css';

const copy = {
  en: { title: 'Q&A', more: 'View all questions' },
  zh: { title: '常见问题', more: '查看全部问题' },
};

type QuestionId = (typeof faq.groups)[number]['entries'][number]['id'];

const questionIds = new Set<QuestionId>([
  'is-atd-free',
  'intel-macs',
  'which-models',
  'where-is-data-stored',
]);

const questions = faq.groups.flatMap(({ entries }) =>
  entries.filter(({ id }) => questionIds.has(id)),
);

export function FaqSection() {
  const lang = useLang();
  const t = useCopy(copy);

  return (
    <Section id="faq" title={t.title}>
      <div className="home-faq">
        <div className="home-faq__list">
          {questions.map(({ id, question, answer }) => (
            <details key={id} className="home-faq__item">
              <summary className="home-faq__question">
                <span>{question[lang]}</span>
                <ChevronDown aria-hidden="true" />
              </summary>
              <div className="home-faq__panel">
                <div className="home-faq__answer">
                  {answer[lang].map((paragraph) => (
                    <p key={paragraph}>{paragraph}</p>
                  ))}
                </div>
              </div>
            </details>
          ))}
        </div>
        <Link className="btn-plain home-faq__more" to={pagePath(lang, 'faq')}>
          {t.more}
          <ArrowRight aria-hidden="true" />
        </Link>
      </div>
    </Section>
  );
}
