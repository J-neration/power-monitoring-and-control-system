import Link from "next/link";
import type { ReactNode } from "react";

export type CrumbItem = {
  label: string;
  /** 없으면 링크가 아닌 텍스트(현재 위치 등)로 표시 */
  href?: string;
};

type Props = {
  /** 상위 페이지로 가는 명시적 뒤로가기 버튼 (브라우저 기록이 아니라 계층 기준) */
  back: { href: string; label: string };
  items: CrumbItem[];
  /** 띠 오른쪽에 붙는 버튼들 (통신 로그·LIVE 등) */
  actions?: ReactNode;
};

/**
 * 페이지 상단 위치 표시 + 뒤로가기 띠.
 * 전체화면(관제모드/F11)에서는 브라우저 ← 버튼이 안 보이므로 화면 안에 항상 노출한다.
 *
 * 페이지 <main> 밖(바로 위)에 두고 위치·높이를 페이지와 무관하게 고정한다.
 * 그래야 장비 → 현장 → 대시보드로 ← 를 연달아 눌러도 버튼이 같은 자리에 있다.
 */
export default function PageBreadcrumb({ back, items, actions }: Props) {
  const lastIdx = items.length - 1;
  return (
    <div className="pmcs-crumb-strip">
      <div className="pmcs-crumb-strip-inner">
        <div className="pmcs-crumbbar">
          <Link
            href={back.href}
            className="pmcs-back-btn"
            title={`${back.label}(으)로 돌아가기`}
            aria-label={`${back.label}(으)로 돌아가기`}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M19 12H5" />
              <path d="m12 19-7-7 7-7" />
            </svg>
          </Link>

          <nav className="pmcs-crumbs" aria-label="현재 위치">
            <ol>
              {items.map((item, i) => {
                const isCurrent = i === lastIdx;
                const content = item.label;
                return (
                  <li key={`${i}-${item.label}`}>
                    {i > 0 ? (
                      <span className="pmcs-crumb-sep" aria-hidden="true">›</span>
                    ) : null}
                    {isCurrent || !item.href ? (
                      <span
                        className={`pmcs-crumb${isCurrent ? " pmcs-crumb--current" : ""}`}
                        aria-current={isCurrent ? "page" : undefined}
                      >
                        {content}
                      </span>
                    ) : (
                      <Link href={item.href} className="pmcs-crumb pmcs-crumb--link">
                        {content}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ol>
          </nav>
        </div>
        {actions ? <div className="pmcs-crumb-actions">{actions}</div> : null}
      </div>
    </div>
  );
}
