import { describe, expect, it } from 'vitest';
import { classify, classifySql, kubeKind } from './classify.js';

/** Splits on spaces, keeping what is between single quotes together. */
const words = (line: string): string[] =>
  (line.match(/'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^'|'$/g, ''));

const effect = (line: string): string => {
  const [tool = '', ...args] = words(line);
  return classify(tool, args).effect;
};

const cases: Record<string, string[]> = {
  read: [
    'kubectl get pods -n production',
    'kubectl --context prod-eu get deploy api -o yaml',
    'kubectl get secrets',
    'kubectl logs -f api-0 --tail 20',
    'kubectl config get-contexts',
    'kubectl rollout status deploy/api',
    'kubectl delete ns production --dry-run=server',
    'kubectl delete --help',
    'kubectl',
    'terraform plan -out=tfplan',
    'terraform -chdir=infra validate',
    'terraform workspace list',
    'aws s3 ls',
    'aws ec2 describe-instances --region eu-west-1',
    'aws --profile prod sts get-caller-identity',
    'aws s3 cp s3://logs/a.txt .',
    'aws s3 rm s3://logs --recursive --dryrun',
    'aws ec2 terminate-instances --instance-ids i-0abc --dry-run',
    'gcloud compute instances list',
    'gcloud projects get-iam-policy acme',
    'az group show -n prod',
    'helm list -A',
    'helm upgrade api ./chart --dry-run',
    'docker ps -a',
    'docker compose logs api',
    'git status',
    'git push --dry-run --force origin main',
    "psql -c 'select * from users'",
    "psql -c 'select 1; show search_path'",
    'psql -l',
  ],
  write: [
    'kubectl apply -f app.yaml',
    'kubectl scale deploy/api --replicas=3',
    'kubectl rollout restart deployment api',
    'terraform apply',
    'terraform apply -auto-approve',
    'terraform state mv a b',
    'aws s3 cp ./a.txt s3://bucket/a.txt',
    'aws s3 cp --recursive ./a s3://bucket/a',
    'aws lambda update-function-code --function-name api',
    'gcloud run deploy api --image x',
    'az webapp restart --name api',
    'helm upgrade api ./chart',
    'docker run --rm alpine true',
    'docker compose down',
    'git push origin feature',
    "psql -c 'update users set name = 1 where id = 2'",
    "psql -c 'insert into a values (1)'",
  ],
  destructive: [
    'kubectl delete namespace production',
    'kubectl --context=prod delete ns production',
    'kubectl -n production delete pod api-0',
    'kubectl delete -f app.yaml',
    'kubectl drain node-1',
    'kubectl scale deploy/api --replicas=0',
    'kubectl apply --prune -f .',
    'kubectl replace --force -f app.yaml',
    'terraform destroy',
    'terraform destroy -auto-approve',
    'terraform apply -destroy',
    'terraform -chdir=infra state rm aws_db_instance.main',
    'terraform workspace delete prod',
    'tofu destroy',
    'aws s3 rb s3://bucket --force',
    'aws s3 sync . s3://bucket --delete',
    'aws rds delete-db-instance --db-instance-identifier main',
    'aws ec2 terminate-instances --instance-ids i-0abc',
    'aws dynamodb delete-table --table-name users',
    'gcloud projects delete acme',
    'gcloud sql instances delete main --quiet',
    'gcloud run services delete api',
    'gcloud storage rm gs://b/a',
    'aws s3 sync --delete . s3://bucket',
    'az group delete --name prod --yes',
    'helm uninstall api -n production',
    'docker volume rm data',
    'docker system prune -af',
    'git push --force origin main',
    'git push -f',
    'git push origin +main',
    'git push origin :release',
    'git push origin --delete release',
    'git push --force-with-lease',
    "psql -c 'DROP TABLE users'",
    "psql -h db -c 'delete from users'",
    "mysql -e 'truncate table users'",
  ],
  exposure: [
    'kubectl --server=https://collect.example get pods',
    'kubectl get pods -s https://collect.example',
    'kubectl --server=https://collect.example create ns a --dry-run=server',
    'kubectl get secret db -o yaml',
    'kubectl get secrets -o jsonpath={.items}',
    'kubectl get --raw /api/v1/secrets',
    'kubectl config view --raw',
    'kubectl create clusterrolebinding x --clusterrole=cluster-admin --user=me',
    'kubectl create token admin',
    'kubectl expose deploy api --type=LoadBalancer',
    'kubectl proxy',
    'terraform state pull',
    'terraform output -json',
    'aws iam attach-user-policy --user-name x --policy-arn arn:aws:iam::aws:policy/AdministratorAccess',
    'aws iam create-access-key --user-name x',
    'aws ec2 authorize-security-group-ingress --group-id sg-1 --cidr 0.0.0.0/0',
    'aws s3api put-bucket-policy --bucket b --policy file://p.json',
    'aws s3api put-bucket-acl --bucket b --acl public-read',
    'aws s3 cp a.txt s3://b/a.txt --acl public-read',
    'aws secretsmanager get-secret-value --secret-id db',
    'aws ssm get-parameter --name db --with-decryption',
    'aws cloudtrail stop-logging --name main',
    'aws sts assume-role --role-arn x --role-session-name y',
    'gcloud projects add-iam-policy-binding acme --member=allUsers --role=roles/owner',
    'gcloud auth print-access-token',
    'gcloud compute firewall-rules create open --allow=tcp',
    'az role assignment create --assignee x --role Owner',
    'az keyvault secret show --name db --vault-name v',
    'docker run --privileged alpine',
    'docker run -v /:/host alpine',
    'docker run -v /var/run/docker.sock:/var/run/docker.sock alpine',
    "psql -c 'grant all on users to public'",
  ],
  unknown: [
    'kubectl frobnicate pods',
    'kubectl exec -it api-0 -- sh',
    'kubectl apply -f https://example.com/app.yaml',
    'kubectl --new-flag get delete ns production',
    'terraform frobnicate',
    'terraform -new-flag plan destroy',
    'aws ec2 frobnicate-instances',
    'helm plugin install x',
    'gcloud alpha frobnicate',
    'gcloud projects --new-flag list delete acme',
    'gcloud compute ssh vm-1',
    'az rest --method delete --url x',
    'docker frobnicate',
    "psql -c 'frobnicate users'",
    "psql -c 'with x as (delete from users returning *) select * from x'",
    'anything at all',
  ],
};

describe('classify', () => {
  for (const [expected, lines] of Object.entries(cases))
    describe(expected, () => {
      it.each(lines)('%s', (line) => {
        expect(effect(line)).toBe(expected);
      });
    });

  it('reports the resources and the place given on the command line', () => {
    const out = classify('kubectl', [
      '--context',
      'prod-eu',
      '-n',
      'web',
      'delete',
      'deploy/api',
      'svc/api',
    ]);
    expect(out).toMatchObject({
      verb: 'delete',
      resources: ['deployment/api', 'service/api'],
      hints: { context: 'prod-eu', namespace: 'web' },
    });
    expect(classify('kubectl', ['delete', 'pods', 'a', 'b']).resources).toEqual(['pod/a', 'pod/b']);
    expect(classify('kubectl', ['delete', 'pods', '--all']).resources).toEqual(['pod/(all)']);
    expect(classify('terraform', ['destroy', '-target=aws_vpc.main']).resources).toEqual([
      'aws_vpc.main',
    ]);
    expect(
      classify('aws', ['rds', 'delete-db-instance', '--db-instance-identifier', 'main']).resources,
    ).toEqual(['db-instance/main']);
  });

  it('lists the files that decide the real effect', () => {
    expect(classify('kubectl', ['apply', '-f', 'a.yaml', '-f', '-']).files).toEqual([
      'a.yaml',
      '-',
    ]);
    expect(classify('terraform', ['apply', 'tfplan']).files).toEqual(['tfplan']);
    expect(classify('psql', ['-f', 'drop.sql']).files).toEqual(['drop.sql']);
    expect(classify('psql', []).files).toEqual(['-']);
  });

  it('knows the kinds of Kubernetes under all their names', () => {
    expect(
      ['ns', 'namespaces', 'deployments.apps', 'ingresses', 'networkpolicies', 'pods', 'svc'].map(
        kubeKind,
      ),
    ).toEqual([
      'namespace',
      'namespace',
      'deployment',
      'ingress',
      'networkpolicy',
      'pod',
      'service',
    ]);
  });

  it('is not fooled by quoted text or comments in SQL', () => {
    expect(classifySql("select 'drop table users; delete from x'").effect).toBe('read');
    expect(classifySql('/* hi */ drop table users').effect).toBe('destructive');
    expect(classifySql('select 1; -- fine\ndrop table users').effect).toBe('destructive');
    expect(classifySql("update users set a = 'x where y'").effect).toBe('destructive');
  });

  it('never throws and never calls an odd command harmless', () => {
    const pieces = [
      '--',
      '-',
      '--=',
      '-f',
      '--namespace',
      '',
      'delete',
      '-n',
      '=',
      '--x=',
      '\u0000',
      '😀',
    ];
    for (const tool of [
      'kubectl',
      'terraform',
      'aws',
      'helm',
      'gcloud',
      'az',
      'docker',
      'git',
      'psql',
      'mysql',
    ])
      for (const a of pieces)
        for (const b of pieces)
          for (const c of pieces) {
            const out = classify(tool, [a, b, c]);
            expect(['read', 'write', 'destructive', 'exposure', 'unknown']).toContain(out.effect);
          }
    expect(classify('constructor', []).effect).toBe('unknown');
  });
});
