import { githubAdapter } from './github.js';

// Curated free storefront starters verified for the KTM pilot.
// These are fetched live from GitHub (metadata, license, commit, tree); nothing
// here is a hand-written candidate card. They are listed explicitly because
// generic GitHub search ranks by stars and misses small, high-quality starters
// such as thefrontkit, and because QuickCart was named in the KTM issue.
export const CURATED_REPOS = [
  'Blazity/enterprise-commerce',
  'GreatStackDev/gocart',
  'zeon-studio/commerceplate',
  'thefrontkit/nextjs-ecommerce-starter',
  'GreatStackDev/QuickCart',
];

const DEMO_OVERRIDES = {
  // The starter has no public storefront demo. Its marketing page is not a
  // storefront, so do not present it as one; screenshots use a local build.
  'thefrontkit/nextjs-ecommerce-starter': '',
  'GreatStackDev/QuickCart': '',
  // The project homepage is a Zeon Studio preview wrapper; use the actual demo.
  'zeon-studio/commerceplate': 'https://commerceplate.netlify.app/',
};

export const curatedAdapter = {
  id: 'curated',
  label: 'SAPUN — проверенные free starters',
  description: 'Небольшой курируемый список бесплатных storefront-стартеров с открытым кодом. Метаданные, лицензия, commit и демо проверяются через GitHub API.',
  search(brief, ctx = {}) {
    return githubAdapter.search(brief, {
      ...ctx,
      repoList: CURATED_REPOS,
      demoOverrides: DEMO_OVERRIDES,
      allowLowStars: true,
    });
  },
};
