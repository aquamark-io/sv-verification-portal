/**
 * Create a new Secure Vendor portal user by hand (the site's join form normally does this; see lib/onboarding.js).
 * Members sign in with a code emailed to them, so there's no password to set or send.
 *
 * Usage:
 *   node scripts/create-user.js "vendor@example.com" "Acme Software"
 *
 * Optional 3rd arg for logo filename (must already be in the vendor-logos bucket):
 *   node scripts/create-user.js "vendor@example.com" "Acme Software" "acme-logo.png"
 */
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

async function createUser() {
  const [,, email, companyName, logoFilename] = process.argv;
  if (!email || !companyName) {
    console.error('Usage: node scripts/create-user.js <email> <company_name> [logo_filename]');
    process.exit(1);
  }
  const { data, error } = await supabase.from('sv_users')
    .insert({ email: email.toLowerCase().trim(), company_name: companyName, logo_url: logoFilename || null, certification_status: 'applied' })
    .select().single();
  if (error) {
    console.error('Error creating user:', error.message);
    process.exit(1);
  }
  console.log('\nUser created.\n');
  console.log('  ID:      ', data.id);
  console.log('  Email:   ', data.email);
  console.log('  Company: ', data.company_name);
  console.log('  Member #:', data.member_number);
  console.log('\n  They sign in at the portal with their email; a code is emailed to them.\n');
}

createUser().catch(err => { console.error('Unexpected error:', err); process.exit(1); });
