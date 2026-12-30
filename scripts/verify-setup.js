#!/usr/bin/env node

/**
 * Verifies the AI Interview Assistant configuration: required environment
 * variables, the Pinecone index (existence and dimension), and Groq access.
 */

require('dotenv').config({ path: '.env.local' });
require('dotenv').config();

const EXPECTED_DIMENSION = 768; // lib/embeddings.ts

function isSet(name) {
  const value = process.env[name];
  return !!value && !/^your-.*-key$/.test(value);
}

async function verifySetup() {
  console.log('🔍 Verifying AI Interview Assistant setup...\n');
  let allGood = true;

  console.log('📋 Required environment variables:');
  for (const name of ['DEEPGRAM_API_KEY', 'GROQ_API_KEY', 'PINECONE_API_KEY']) {
    const ok = isSet(name);
    console.log(`${ok ? '✅' : '❌'} ${name}: ${ok ? 'configured' : 'missing'}`);
    allGood &&= ok;
  }

  console.log('\n📋 Optional:');
  console.log(`${isSet('TAVILY_API_KEY') ? '✅' : '⚠️'} TAVILY_API_KEY: ${isSet('TAVILY_API_KEY') ? 'configured' : 'not set (no web search fallback)'}`);
  console.log(`ℹ️ GROQ_MODEL: ${process.env.GROQ_MODEL || 'openai/gpt-oss-120b (default)'}`);

  if (!allGood) {
    console.log('\n❌ Setup incomplete. Add the missing variables to .env or .env.local.');
    return;
  }

  console.log('\n🧪 Testing connections...');
  try {
    const { Pinecone } = require('@pinecone-database/pinecone');
    const pinecone = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
    const indexName = process.env.PINECONE_INDEX_NAME || 'interview-docs';
    const index = (await pinecone.listIndexes()).indexes?.find(i => i.name === indexName);
    if (!index) {
      console.log(`❌ Pinecone: index "${indexName}" not found. Run: npm run setup-pinecone`);
      allGood = false;
    } else if (index.dimension !== EXPECTED_DIMENSION) {
      console.log(`❌ Pinecone: index "${indexName}" has dimension ${index.dimension}, expected ${EXPECTED_DIMENSION}. Delete it and run: npm run setup-pinecone`);
      allGood = false;
    } else {
      console.log(`✅ Pinecone: index "${indexName}" ready (${EXPECTED_DIMENSION} dimensions)`);
    }
  } catch (error) {
    console.log(`❌ Pinecone: connection failed - ${error.message}`);
    allGood = false;
  }

  try {
    const Groq = require('groq-sdk');
    const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
    const model = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
    const models = await groq.models.list();
    const available = models.data.some(m => m.id === model);
    console.log(`${available ? '✅' : '❌'} Groq: model "${model}" ${available ? 'available' : 'not available for this key'}`);
    allGood &&= available;
  } catch (error) {
    console.log(`❌ Groq: connection failed - ${error.message}`);
    allGood = false;
  }

  console.log('\n' + '='.repeat(50));
  console.log(allGood
    ? '🎉 Setup verified. Start the app with: npm run dev'
    : '❌ Setup verification failed. Fix the issues above.');
}

verifySetup().catch(error => {
  console.error('❌ Verification script failed:', error.message);
  process.exit(1);
});
